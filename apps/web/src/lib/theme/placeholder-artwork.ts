export type PlaceholderArtworkKind = "account" | "album" | "artist" | "playlist";

// Paper, ink and a spot colour. Use the same ink for the artwork and the player.
const palettes = [
  ["#1c3354", "#a5cae8", "#f97754"],
  ["#f0e5d4", "#af4026", "#273c54"],
  ["#34243a", "#f1ad86", "#da5748"],
  ["#2f3934", "#c8d48a", "#f19469"],
  ["#ecd1be", "#56314b", "#ef6744"],
  ["#172e33", "#77cec1", "#f1dfb2"],
  ["#e7dcaa", "#204d45", "#f37646"],
  ["#42274d", "#d3b3ea", "#ff9073"],
  ["#20222b", "#ff7550", "#efddbd"],
  ["#efd4d8", "#803550", "#405485"],
  ["#242b52", "#c7bcff", "#ef6473"],
  ["#d8e2df", "#25536c", "#d9674c"],
  ["#6c3026", "#f7cd86", "#ea7660"],
  ["#edc351", "#222a37", "#ed5830"],
  ["#24433a", "#f4d8ad", "#8cc4a3"],
  ["#dae0f4", "#43407a", "#fc7959"],
] as const;

type Colors = (typeof palettes)[number];

function hash(value: string): number {
  let seed = 2166136261;
  for (const character of value) {
    seed = Math.imul(seed ^ (character.codePointAt(0) ?? 0), 16777619);
  }
  // Mix the high bits too, so adjacent IDs don't produce near-identical designs.
  seed = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
  seed = Math.imul(seed ^ (seed >>> 15), 0x846ca68b);
  return (seed ^ (seed >>> 16)) >>> 0;
}

function palette(seed: number) {
  return palettes[seed % palettes.length]!;
}

export function placeholderArtworkAccent(id: string): string {
  return palette(hash(id))[1];
}

function repeat(count: number, draw: (i: number) => string) {
  return Array.from({ length: count }, (_, i) => draw(i)).join("");
}

function disc(x: number, y: number, r: number, fill: string) {
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
}

function album(seed: number, [paper, ink, spot]: Colors) {
  const width = 8 + (seed % 6);
  switch (seed % 8) {
    case 0:
      return `<g fill="none" stroke="${ink}" stroke-width="${width}">${repeat(16, (i) => `<circle cx="65" cy="190" r="${14 + 18 * i}"/>`)}</g>`;
    case 1:
      return `<g transform="rotate(34 128 128)">${repeat(12, (i) => `<rect x="${i * 32 - 60}" y="${Math.round(-115 + 120 * Math.sin(i * 0.54))}" width="21" height="270" rx="10"/>`)}</g>`;
    case 2:
      return (
        disc(128, 128, 109, ink) +
        disc(128, 128, 78, paper) +
        disc(128, 128, 56, ink) +
        disc(128, 128, 22, spot) +
        '<path d="M128 0h128v128H128z" fill="' +
        paper +
        '"/>' +
        disc(184, 72, 45, spot)
      );
    case 3:
      return repeat(
        16,
        (i) =>
          `<path transform="translate(${(i % 4) * 64} ${Math.floor(i / 4) * 64}) rotate(${((seed >>> i) % 4) * 90} 32 32)" d="M0 0h64A64 64 0 0 1 0 64Z" fill="${i === 5 ? spot : ink}"/>`,
      );
    case 4:
      return (
        repeat(
          14,
          (i) =>
            `<ellipse cx="128" cy="128" rx="23" ry="117" transform="rotate(${(i * 180) / 14} 128 128)"/>`,
        ) + disc(128, 128, 29, paper)
      );
    case 5:
      return `<g fill="none" stroke="${ink}" stroke-width="${width}">${repeat(19, (i) => `<path d="M-16 ${i * 21 - 63}c100 -130 176 130 288 0"/>`)}</g>`;
    case 6:
      return (
        disc(128, 114, 91, spot) +
        repeat(7, (i) => `<path d="M0 ${129 + 20 * i}h256v${4 + i * 2}H0z"/>`)
      );
    default:
      return repeat(
        6,
        (i) =>
          `<path d="M${i * 46 - 4} 0h38v256h-38Z" fill="${i === 2 ? spot : ink}" transform="skewY(-35) translate(0 ${i * 64 - 83})"/>`,
      );
  }
}

function playlist(seed: number, [, ink, spot]: Colors) {
  const count = 4 + (seed % 4);
  return `<g transform="rotate(${-32 + (seed % 17)} 128 128)">${repeat(count, (i) => `<rect x="${-54 + ((seed >>> (3 * i)) % 8) * 14}" y="${((i + 0.1) * 256) / count}" width="246" height="${192 / count}" rx="${96 / count}" fill="${i === 1 ? spot : ink}"/>`)}</g>`;
}

// A profile with headphones. The hair shares the figure's colour, so each style reads by its outline.
const crown = "M60 112C54 60 90 34 128 34C146 34 158 42 164 52L128 98L100 118Z";
const hairStyles = [
  `<path d="${crown}"/>`,
  '<path d="M50 160C30 70 82 30 128 30C148 30 160 38 166 52L140 96L148 158C122 172 74 174 50 160Z"/>',
  `<circle cx="80" cy="56" r="22"/><path d="${crown}"/>`,
  `<path d="M70 84C30 92 26 152 40 180C54 150 66 130 88 112Z"/><path d="${crown}"/>`,
];

function artist(seed: number, [paper, , spot]: Colors) {
  const band = "M114 90C108 64 108 44 114 25";
  // Scaled up so the head fills the frame; the band still clears the top edge.
  return `<g transform="translate(114 118) scale(1.42) translate(-124 -100)">
 <path d="M18 256C22 198 70 174 128 174C184 174 226 196 236 256Z"/><path d="M106 136L152 150L154 180L104 180Z"/>
 <circle cx="124" cy="100" r="60"/><path d="M172 64C184 74 188 86 188 94L202 120C196 124 190 124 186 124C190 130 190 136 184 140C188 148 184 158 172 160C160 162 146 164 136 166L120 150Z"/>
 ${hairStyles[seed % hairStyles.length]}
 <path d="M160 100q8 6 16 0" fill="none" stroke="${paper}" stroke-width="5" stroke-linecap="round"/>
 <path d="${band}" fill="none" stroke="${paper}" stroke-width="29"/><path d="${band}" fill="none" stroke="${spot}" stroke-width="17"/>
 <rect x="92" y="82" width="46" height="68" rx="23" fill="${spot}" stroke="${paper}" stroke-width="6"/>
 <rect x="106" y="97" width="18" height="38" rx="9"/></g>`;
}

function account(seed: number, [paper, ink]: Colors) {
  const petals = 5 + (seed % 5);
  const flower = repeat(
    petals,
    (i) =>
      `<circle cx="128" cy="70" r="${petals < 7 ? 42 : 36}" transform="rotate(${(360 * i) / petals} 128 128)"/>`,
  );
  const shape = [
    flower,
    '<path d="M35 122 45 39 106 67Q128 62 150 67L211 39 221 122Q228 210 128 210T35 122"/>',
    '<rect x="48" y="62" width="160" height="139" rx="35"/><path d="M120 63V35h16v28zm-90 43h20v46H30zm176 0h20v46h-20z"/>' +
      disc(128, 37, 14, ink),
    disc(128, 128, 83, ink) + disc(69, 69, 35, ink) + disc(187, 69, 35, ink),
  ][(seed >>> 6) % 4];
  return (
    shape +
    disc(128, 128, 65, ink) +
    `<g transform="rotate(${(seed % 31) - 15} 128 128)" fill="${paper}">
 <rect x="96" y="96" width="15" height="33" rx="7"/><rect x="145" y="96" width="15" height="33" rx="7"/>
 <path d="M99 150Q128 178 157 150" stroke="${paper}" fill="none" stroke-width="11" stroke-linecap="round"/></g>`
  );
}

const renderers = {
  album,
  artist,
  playlist,
  account,
};

export function placeholderArtworkDataUri(kind: PlaceholderArtworkKind, id: string): string {
  const key = hash(id);
  const colors = palette(key);
  const [paper, ink] = colors;
  const seed = key >>> 4;
  const transform =
    kind === "artist"
      ? seed & 16
        ? "translate(256 0) scale(-1 1)"
        : ""
      : // The sunset keeps its horizon at the bottom; other album designs can turn.
        kind === "album" && seed % 8 !== 6
        ? `rotate(${((seed >>> 8) % 4) * 90} 128 128)`
        : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><path fill="${paper}" d="M0 0h256v256H0z"/><g fill="${ink}" transform="${transform}">${renderers[kind](seed, colors)}</g></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
