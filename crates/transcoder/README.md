# Streamist transcoder

Cloudflare Containers向けの、署名URLを介してメディアを変換するHTTP executorです。入力をローカル一時領域へストリームし、プロセス内の音声・タグ・画像パイプラインで変換して、結果を署名済みR2 URLへPUTします。外部コマンドは一切起動しません。コーデックはpure Rustか、`crates/media-sys/vendor` のCライブラリを静的リンクしたものです。起動時にエンコーダの初期化を検査し、失敗すればreadyになる前に終了します。

## API

- `GET /healthz`: liveness
- `GET /readyz`: readiness
- `POST /v1/jobs`: 変換を同期実行し、完了結果を返す

`job_id` は同一コンテナプロセス内のidempotency keyです。同一payloadの完了済みリクエストは保存済み結果を返し、異なるpayloadでの再利用は409になります。永続的・クラスタ全体のidempotencyは呼び出し側のDurable Object / Workflowでも保証してください。

```json
{
  "job_id": "job_01HX",
  "input": {
    "url": "https://signed-r2.example/input",
    "expected_size_bytes": 1048576,
    "expected_sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  },
  "operation": {
    "type": "batch",
    "outputs": [
      {
        "type": "audio",
        "name": "track-1-opus-96",
        "codec": "opus",
        "bitrate_kbps": 96,
        "start_frame": 0,
        "end_frame": 13500000,
        "time_base": 75,
        "output": { "url": "https://signed-r2.example/track-1.weba" }
      },
      {
        "type": "image",
        "name": "cover-480",
        "width": 480,
        "quality": 80,
        "source": "embedded_artwork",
        "optional": true,
        "output": { "url": "https://signed-r2.example/cover-480.avif" }
      }
    ]
  },
  "callback_url": "https://api.example/jobs/job_01HX/callback"
}
```

`batch` は1入力を一度だけdownloadし、最大512個の音声・画像outputを生成します。画像outputの`source`は`input`または`embedded_artwork`です。後者はタグに埋め込まれた画像のうち`picture`番目（0から。front coverを先頭に、同じ画像の重複を除いた順）をdecodeします。`picture` outputは、その画像をタグに入っていたバイト列のまま保存します。画像が存在しないかdecodeできない場合は、その番号のoutputを`discarded_outputs`として返します。使った画像は`embedded_pictures`（番号、SHA-256、media type、種類）で、要求した番号より後ろにある画像の数は`skipped_pictures`で返します。`expected_sha256` は任意指定の64桁hex SHA-256です。指定時はダウンロード中に計算したdigestと照合し、不一致なら変換もuploadも行いません。完了レスポンスおよびcallbackの各 `outputs[]` は `name`, `bytes`, `content_type`, `sha256` を含み、画像では `width`, `height` も返します。音声入力ではタグを正規化した`source_metadata`も返します。その`raw_tags`は、正規化の対象外のものも含む全テキストタグです（1値64 KiB、合計256 KiBまで）。Workflow側は出力をR2 HEADと照合します。署名URLのquery/fragmentはidempotency fingerprintから除外されるため、retry時に署名が更新されても同じjobとして扱われます。URLのqueryを含む署名情報はログへ出力しません。

```json
{
  "job_id": "job_01HX",
  "status": "completed",
  "outputs": [
    {
      "name": "audio",
      "bytes": 98304,
      "content_type": "audio/webm; codecs=opus",
      "sha256": "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
    }
  ]
}
```

新規アップロードの出力プリセットは [Core](../../packages/core/src/media.ts) の `DEFAULT_IMAGE_PRESET` と `DEFAULT_AUDIO_PRESETS` で管理します。

画像の指定幅は 1〜16,384 px、AVIF 品質は 1〜100 です。`image` 操作は異なる幅を最大16件指定できます。入力はJPEG, PNG, WebP, TIFF, BMP, GIF, ICO, TGA, QOI, PNM（`image` crate）、HEIF/HEIC/AVIF（libheif + libde265 + libaom）、JPEG XL（jxl-oxide）です。形式はファイル名ではなく内容で判定します。orientationを適用し、ICCをlcms2でsRGBへ変換したあと、16-bit linear lightでLanczos3縮小（premultiplied alpha、拡大なし）し、libaomでAVIF（既定の品質80、speed 6）を生成します。メタデータは出力しません。

音声は Opus のみを生成し、1〜512 kbps の整数で指定できます。unconstrained VBR、`application=audio`、20 ms frame、complexity 10を明示します。入力はFLAC, WAV, AIFF, CAF, ALAC/AAC (MP4), MP3, Vorbis, Matroska（symphonia。中のOpusはlibopusで復号）、APE（ape-decoder）、TAK, TTA（`crates/tak`, `crates/tta`）、WavPack（libwavpack）です。

ステレオへdownmixし、libsoxrで48 kHzへ変換します。同じ範囲の複数の bitrateは1回のdecodeを共有し、範囲ごとのjobは並列に実行します（既定はコア数の半分）。WebMはcuesを先頭に置き、固定のmuxing app `streamist` 以外のメタデータ・時刻・乱数UIDを含まないため、同じ入力からは同じバイト列になります。`cue_split` は、検証済みのミリ秒単位の開始・終了位置とトラック別PUT URLを受け取ります。

## Local mode

`streamist-transcoder local INPUT` は、HTTPサーバーを起動せずに同じbatch requestを1回だけ実行します。標準入力から `POST /v1/jobs` と同じJSONを読み、`input.url` の代わりにローカルの `INPUT` を読み込み、変換結果を署名済みPUT URLへアップロードし、結果JSONを標準出力へ書きます。`expected_sha256` と `MAX_INPUT_BYTES` はダウンロード時と同じく検証します。`JOB_TIMEOUT_SECONDS` 未設定時のtimeoutは6時間です。

必要なものはすべてバイナリに含まれるので、ビルドしたバイナリをそのまま使えます。`--no-default-features` で HTTP サーバーを外すと `local` 専用になり、CLI の npm パッケージにはこちらを同梱します。コンテナでも同じ処理です。

```sh
cargo build --release -p streamist-transcoder --no-default-features
target/release/streamist-transcoder local album/disc.tak < request.json > result.json
docker build -t streamist-transcoder:local -f crates/transcoder/Dockerfile .
docker run --rm -i --read-only --tmpfs /tmp -v "$PWD/album:/input:ro" \
  streamist-transcoder:local local /input/disc.flac < request.json > result.json
```

requestの取得と結果の登録は `streamist upload --transcode local` が行います（`packages/cli/README.md`）。

## Configuration

| Variable                  |        Default | Description                                    |
| ------------------------- | -------------: | ---------------------------------------------- |
| `BIND_ADDR`               | `0.0.0.0:8080` | listen address                                 |
| `MAX_CONCURRENCY`         |            `1` | 同時変換数                                     |
| `MAX_INPUT_BYTES`         |   `2147483648` | 入力上限                                       |
| `MAX_OUTPUT_BYTES`        |   `2147483648` | 出力ごとの上限                                 |
| `JOB_TIMEOUT_SECONDS`     |          `900` | download・変換・upload全体のtimeout            |
| `MAX_IDEMPOTENCY_ENTRIES` |        `10000` | プロセス内の完了結果キャッシュ上限             |
| `ALLOW_HTTP_LOCALHOST`    |        `false` | ローカルintegration testだけでHTTP URLを許可   |
| `AUDIO_WORKERS`           |              - | 並列に処理する音声範囲数（既定はコア数の半分） |
| `MAX_AUDIO_SECONDS`       |              - | 受け付ける音声の最大長（既定は無制限）         |
| `RUST_LOG`                |              - | tracing filter                                 |

外部URLはHTTPSのみで、redirect、userinfo、shell実行を許可しません。署名URLはログへ出しません。

## Layout

- `src/executor/`: job実行（`mod.rs`）、request検証（`validate.rs`）、local mode（`local.rs`）
- `src/media/audio/`: decode（形式ごとのsource）、resample、Opus、WebM、範囲ごとの並列encode
- `src/media/image/`: decode、libheif、resize、palette、variant生成
- `src/media/tags.rs`: タグと埋め込み画像
- `crates/media-sys/`: libopus, libsoxr, libwavpack, libaom, libde265, libheif のvendor sourceとFFI
- `crates/tak/`, `crates/tta/`: TAK・TTAのRust decoder
- `examples/`: `encode_audio`, `render_image`, `read_tags`（手元での計測・確認用）
- `scripts/smoke.ts`: コンテナイメージのend-to-end smoke test（CIで実行）

## Development

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
docker build --platform linux/amd64 -t streamist-transcoder -f crates/transcoder/Dockerfile .
vp run test:transcoder-smoke streamist-transcoder
```

ビルドにはCMakeとC/C++コンパイラが必要です。NASMがあればlibaomのSIMDを有効にします（ない場合もビルドできますがAVIF encodeが遅くなります）。コンテナはDebian trixie上の非root UID/GID `10001` で動作し、バイナリ以外にはCA証明書とC++ runtimeだけを含みます。
