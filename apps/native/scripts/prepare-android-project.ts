import { cp, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const androidRoot = join(appRoot, "src-tauri", "gen", "android");

const appIcon = await readFile(join(appRoot, "src-tauri", "icons", "icon.png"));
if (appIcon.length < 25 || appIcon[24] !== 8) {
  throw new Error("Android requires the bundled PNG icon to use 8-bit channels");
}

const androidIconRoot = join(appRoot, "src-tauri", "icons", "android");
const androidResourcesRoot = join(androidRoot, "app", "src", "main", "res");
const androidIconDirectories = await readdir(androidIconRoot, { withFileTypes: true });
for (const directory of androidIconDirectories) {
  if (!directory.isDirectory()) {
    throw new Error(`Unexpected file in the Android icon resource root: ${directory.name}`);
  }
  await cp(join(androidIconRoot, directory.name), join(androidResourcesRoot, directory.name), {
    recursive: true,
    force: true,
  });
}

function escapeGradleProperty(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n");
}

const rootBuildFile = join(androidRoot, "build.gradle.kts");
const rootBuild = await readFile(rootBuildFile, "utf8");
const compatibleRootBuild = rootBuild.replace(
  /org\.jetbrains\.kotlin:kotlin-gradle-plugin:[^"]+/,
  "org.jetbrains.kotlin:kotlin-gradle-plugin:2.1.20",
);

if (compatibleRootBuild === rootBuild && !rootBuild.includes("kotlin-gradle-plugin:2.1.20")) {
  throw new Error("Could not locate the generated Kotlin Gradle plugin version");
}

await writeFile(rootBuildFile, compatibleRootBuild);

const buildSrcRoot = join(androidRoot, "buildSrc", "src", "main");
const buildSrcFiles = await readdir(buildSrcRoot, { recursive: true });
const buildTaskRelative = buildSrcFiles.find((path) => path.endsWith("BuildTask.kt"));

if (!buildTaskRelative) {
  throw new Error("Could not locate the generated Tauri BuildTask.kt");
}

const buildTaskFile = join(buildSrcRoot, buildTaskRelative);
const buildTask = await readFile(buildTaskFile, "utf8");
const compatibleBuildTask = buildTask
  .replace(/val executable = """[^\r\n]+""";/, 'val executable = """vp""";')
  .replace(
    /val args = listOf\([^\r\n]+\);/,
    'val args = listOf("exec", "tauri", "android", "android-studio-script");',
  );

if (!compatibleBuildTask.includes('val executable = """vp""";')) {
  throw new Error("Could not configure the generated Tauri executable");
}

await writeFile(buildTaskFile, compatibleBuildTask);

const appJavaRoot = join(androidRoot, "app", "src", "main", "java");
const appJavaFiles = await readdir(appJavaRoot, { recursive: true });
const mainActivityRelative = appJavaFiles.find((path) => path.endsWith("MainActivity.kt"));

if (!mainActivityRelative) {
  throw new Error("Could not locate the generated Android MainActivity.kt");
}

const mainActivityFile = join(appJavaRoot, mainActivityRelative);
let mainActivity = await readFile(mainActivityFile, "utf8");
if (!mainActivity.includes("import androidx.core.view.ViewCompat")) {
  mainActivity = mainActivity.replace(
    "import androidx.activity.enableEdgeToEdge",
    `import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat`,
  );
}
// Generated projects from before the app's background became neutral.
mainActivity = mainActivity.replace("Color.rgb(8, 11, 16)", "Color.rgb(16, 16, 16)");
if (!mainActivity.includes("WindowInsetsCompat.Type.displayCutout()")) {
  mainActivity = mainActivity.replace(
    "    super.onCreate(savedInstanceState)",
    `    super.onCreate(savedInstanceState)
    window.decorView.setBackgroundColor(android.graphics.Color.rgb(16, 16, 16))
    val content = findViewById<android.view.View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, windowInsets ->
      val safeArea = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      view.setPadding(safeArea.left, safeArea.top, safeArea.right, safeArea.bottom)
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)`,
  );
}
if (
  !mainActivity.includes("WindowInsetsCompat.Type.displayCutout()") ||
  !mainActivity.includes("WindowInsetsCompat.CONSUMED") ||
  !mainActivity.includes("android.graphics.Color.rgb(16, 16, 16)")
) {
  throw new Error("Could not configure Android safe-area handling");
}

// The WebView draws the page's scrollbars itself, as an Android view, so the page's CSS cannot hide
// them; the web app draws its own.
if (!mainActivity.includes("override fun onWebViewCreate(")) {
  mainActivity = mainActivity.replace(
    "class MainActivity : TauriActivity() {",
    `class MainActivity : TauriActivity() {
  override fun onWebViewCreate(webView: android.webkit.WebView) {
    super.onWebViewCreate(webView)
    webView.isVerticalScrollBarEnabled = false
    webView.isHorizontalScrollBarEnabled = false
  }
`,
  );
}
if (!mainActivity.includes("webView.isVerticalScrollBarEnabled = false")) {
  throw new Error("Could not turn off the Android WebView scrollbars");
}

// Tauri only handles back navigation for the first activity in the process. When the app is
// reopened after closing while music plays, a new activity is created. Close any open menu or
// dialog before navigating back.
const goBack = `
  /** Without a menu or dialog to close or a page to go back to, the system leaves the app. */
  private val goBack = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      val webView = page
      if (webView == null) {
        leave()
        return
      }
      webView.evaluateJavascript("window.streamistCloseMenu?.() === true") { closed ->
        if (closed != "true") {
          if (webView.canGoBack()) webView.goBack() else leave()
        }
      }
    }

    private fun leave() {
      isEnabled = false
      onBackPressedDispatcher.onBackPressed()
      isEnabled = true
    }
  }
`;
if (!mainActivity.includes("private val goBack")) {
  mainActivity = mainActivity
    .replace(
      "import androidx.activity.enableEdgeToEdge",
      `import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge`,
    )
    .replace(
      "class MainActivity : TauriActivity() {",
      `class MainActivity : TauriActivity() {
  private var page: android.webkit.WebView? = null
${goBack}`,
    )
    .replace(
      "    super.onWebViewCreate(webView)",
      `    super.onWebViewCreate(webView)
    page = webView
    onBackPressedDispatcher.addCallback(this, goBack)`,
    );
} else if (!mainActivity.includes("streamistCloseMenu")) {
  // Upgrade older generated code that predates menu-closing back-button handling.
  mainActivity = mainActivity.replace(
    /\n {2}\/\*\* Off where the page cannot go back[\s\S]*?webView\.canGoBack\(\)\n {2}\}\n/,
    () => goBack,
  );
}
if (
  !mainActivity.includes("window.streamistCloseMenu") ||
  !mainActivity.includes("onBackPressedDispatcher.addCallback(this, goBack)")
) {
  throw new Error("Could not configure the Android back button");
}

// The system's splash screen would leave with the first frame of the window, long before the WebView
// has anything to show, and Android shows none when it restores the app from the recent apps. Cover the
// window until the host reports the first page of the app (`src/splash.rs`).
const cover = `
  private val covers = mutableListOf<android.view.View>()
  private var pageShown = false

  /** Called by the host once a page of the app has loaded. Waits until the WebView can draw it. */
  @androidx.annotation.Keep
  fun showPage() {
    if (pageShown) return
    page?.postVisualStateCallback(0, object : android.webkit.WebView.VisualStateCallback() {
      override fun onComplete(requestId: Long) {
        pageShown = true
        covers.forEach { (it.parent as? android.view.ViewGroup)?.removeView(it) }
        covers.clear()
      }
    })
  }

  private fun coverUntilPageShows() {
    val icon = android.widget.ImageView(this)
    icon.setImageDrawable(applicationInfo.loadIcon(packageManager))
    val cover = android.widget.FrameLayout(this)
    val style = obtainStyledAttributes(intArrayOf(android.R.attr.windowSplashScreenBackground))
    cover.setBackgroundColor(style.getColor(0, android.graphics.Color.BLACK))
    style.recycle()
    // Touches must not reach the page below.
    cover.isClickable = true
    val size = (136 * resources.displayMetrics.density).toInt()
    cover.addView(
      icon,
      android.widget.FrameLayout.LayoutParams(size, size, android.view.Gravity.CENTER),
    )
    (window.decorView as android.view.ViewGroup).addView(
      cover,
      android.view.ViewGroup.LayoutParams(
        android.view.ViewGroup.LayoutParams.MATCH_PARENT,
        android.view.ViewGroup.LayoutParams.MATCH_PARENT,
      ),
    )
    covers += cover
    // The splash screen of the system lies above the cover. Keep it, so that nothing moves.
    splashScreen.setOnExitAnimationListener { splash ->
      if (pageShown) splash.remove() else covers += splash
    }
  }
`;
if (!mainActivity.includes("fun showPage()")) {
  mainActivity = mainActivity
    .replace(
      "class MainActivity : TauriActivity() {",
      () => `class MainActivity : TauriActivity() {${cover}`,
    )
    .replace(
      "    super.onCreate(savedInstanceState)",
      `    super.onCreate(savedInstanceState)
    coverUntilPageShows()`,
    );
}
if (
  !mainActivity.includes("fun showPage()") ||
  !mainActivity.includes("    coverUntilPageShows()")
) {
  throw new Error("Could not cover the Android window until the first page shows");
}

// A tap on the media notification opens the album of the playing track (`PlayingPage.kt`). Tauri's
// plugins would miss the intent of an activity created after the first one in the process.
if (!mainActivity.includes("PlayingPage")) {
  mainActivity = mainActivity
    .replace(
      "    super.onCreate(savedInstanceState)",
      `    // Android restores the app with the intent that once started it.
    if (savedInstanceState == null) {
      app.streamist.playback.PlayingPage.opened(this, intent)
    }
    super.onCreate(savedInstanceState)`,
    )
    .replace(
      "class MainActivity : TauriActivity() {",
      `class MainActivity : TauriActivity() {
  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    app.streamist.playback.PlayingPage.opened(this, intent)
  }
`,
    );
}
if (mainActivity.split("PlayingPage.opened(this, intent)").length !== 3) {
  throw new Error("Could not pass the taps on the media notification on");
}
await writeFile(mainActivityFile, mainActivity);

// Match the splash screen to the background of the pages in the system's theme (`src/splash.html`), and
// show the icon however the app is started; by default Android shows it only from the launcher.
for (const [directory, color] of [
  ["values", "#f7f8fa"],
  ["values-night", "#101010"],
] as const) {
  const themeFile = join(androidResourcesRoot, directory, "themes.xml");
  let theme = await readFile(themeFile, "utf8");
  for (const item of [
    `<item name="android:windowSplashScreenBackground">${color}</item>`,
    '<item name="android:windowSplashScreenBehavior">icon_preferred</item>',
  ]) {
    if (!theme.includes(item)) {
      theme = theme.replace("    </style>", `        ${item}\n    </style>`);
    }
    if (!theme.includes(item)) {
      throw new Error(`Could not configure the splash screen in ${directory}/themes.xml`);
    }
  }
  await writeFile(themeFile, theme);
}

const nativeProfile = process.env.STREAMIST_NATIVE_PROFILE;
if (!nativeProfile) {
  throw new Error("Use scripts/native-profile.ts to select an Android profile before preparing");
}

// Only the production package is signed for release, with the key from the release environment.
const signing = {
  storeFile: process.env.STREAMIST_ANDROID_KEYSTORE_PATH,
  storePassword: process.env.STREAMIST_ANDROID_KEYSTORE_PASSWORD,
  keyAlias: process.env.STREAMIST_ANDROID_KEY_ALIAS,
  keyPassword: process.env.STREAMIST_ANDROID_KEY_PASSWORD,
};
const signingValues = Object.values(signing).filter(Boolean);

if (nativeProfile !== "production" && signingValues.length > 0) {
  throw new Error(`The ${nativeProfile} profile cannot use the release Android signing key`);
}

if (signingValues.length > 0 && signingValues.length !== 4) {
  throw new Error("Android signing configuration is incomplete");
}
if (process.env.STREAMIST_REQUIRE_ANDROID_SIGNING === "true" && signingValues.length !== 4) {
  throw new Error("Android release signing is required but not configured");
}

const appBuildFile = join(androidRoot, "app", "build.gradle.kts");
let appBuild = await readFile(appBuildFile, "utf8");
if (signingValues.length === 4) {
  const generatedSigningProperties = Object.entries({
    ...signing,
    storeFile: resolve(appRoot, signing.storeFile ?? ""),
  })
    .map(([name, value]) => `${name}=${escapeGradleProperty(value ?? "")}`)
    .join("\n");
  await writeFile(
    join(androidRoot, "app", "streamist-signing.properties"),
    `${generatedSigningProperties}\n`,
  );

  if (!appBuild.includes("val streamistSigningProperties")) {
    appBuild = appBuild.replace(
      "\nandroid {",
      `
val streamistSigningProperties = Properties().apply {
    file("streamist-signing.properties").inputStream().use { load(it) }
}

android {`,
    );
    appBuild = appBuild.replace(
      "    buildTypes {",
      `    signingConfigs {
        create("streamistRelease") {
            storeFile = file(streamistSigningProperties.getProperty("storeFile"))
            storePassword = streamistSigningProperties.getProperty("storePassword")
            keyAlias = streamistSigningProperties.getProperty("keyAlias")
            keyPassword = streamistSigningProperties.getProperty("keyPassword")
        }
    }
    buildTypes {`,
    );
    appBuild = appBuild.replace(
      '        getByName("release") {',
      `        getByName("release") {
            signingConfig = signingConfigs.getByName("streamistRelease")`,
    );
  }
  if (!appBuild.includes('signingConfig = signingConfigs.getByName("streamistRelease")')) {
    throw new Error("Could not configure Android release signing");
  }
}
await writeFile(appBuildFile, appBuild);

const gradlePropertiesFile = join(androidRoot, "gradle.properties");
let gradleProperties = "";

try {
  gradleProperties = await readFile(gradlePropertiesFile, "utf8");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
    throw error;
  }
}

if (!/^kotlin\.incremental=false$/m.test(gradleProperties)) {
  const separator = gradleProperties.length > 0 && !gradleProperties.endsWith("\n") ? "\n" : "";
  gradleProperties += `${separator}kotlin.incremental=false\n`;
  await writeFile(gradlePropertiesFile, gradleProperties);
}

console.info(
  `Prepared the generated Android project for Vite+, Kotlin 2.1, and ${
    signingValues.length === 4 ? "signed releases" : "debug builds"
  }.`,
);
