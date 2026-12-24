package app.streamist.update

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import kotlin.concurrent.thread

@InvokeArg
class InstallArgs {
    lateinit var path: String
}

@TauriPlugin
class StreamistUpdatePlugin(private val activity: Activity) : Plugin(activity) {
    private var resumed = true

    /** Android's question, which only an app on the screen can show. */
    private var question: Intent? = null

    override fun onPause(activity: AppCompatActivity) {
        resumed = false
    }

    override fun onResume(activity: AppCompatActivity) {
        resumed = true
        question?.let {
            question = null
            activity.startActivity(it)
        }
    }

    /**
     * Opens the setting that lets this app install packages, unless it is on. Android would ask
     * for it by itself once a package is there, but then drops that package when it is turned on.
     */
    @Command
    fun allow(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || isAllowed()) {
            answerAllowed(invoke)
            return
        }
        val setting = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.fromParts("package", activity.packageName, null),
        )
        startActivityForResult(invoke, setting, "allowResult")
    }

    @ActivityCallback
    fun allowResult(invoke: Invoke, @Suppress("UNUSED_PARAMETER") result: ActivityResult) {
        answerAllowed(invoke)
    }

    private fun answerAllowed(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("allowed", isAllowed()) })
    }

    /** Before Android 8 one setting covers every app, and Android asks for it by itself. */
    private fun isAllowed(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            activity.packageManager.canRequestPackageInstalls()

    /**
     * Installs the package at `path` over this app. Android checks that it is this app, signed
     * with the same key and not older, and ends the app to replace it. The command returns only
     * when the app stays.
     */
    @Command
    fun install(invoke: Invoke) {
        val path = invoke.parseArgs(InstallArgs::class.java).path
        thread(name = "streamist-update") {
            try {
                commit(File(path), invoke)
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Could not install the update")
            }
        }
    }

    private fun commit(apk: File, invoke: Invoke) {
        val installer = activity.packageManager.packageInstaller
        // Left by an update that was never answered.
        for (session in installer.mySessions) {
            installer.abandonSession(session.sessionId)
        }
        val params = PackageInstaller.SessionParams(
            PackageInstaller.SessionParams.MODE_FULL_INSTALL,
        ).apply {
            // Any other app is refused, even one the user would agree to install.
            setAppPackageName(activity.packageName)
            setSize(apk.length())
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                // The user asked for the update in the app. Android may still ask again.
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("streamist.apk", 0, apk.length()).use { output ->
                apk.inputStream().use { it.copyTo(output) }
                session.fsync(output)
            }
            apk.delete()
            session.commit(listen(id, invoke).intentSender)
        }
    }

    /** Answers `invoke` with what becomes of the session `id`. */
    private fun listen(id: Int, invoke: Invoke): PendingIntent {
        val action = "${activity.packageName}.UPDATE_STATUS.$id"
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val status = intent.getIntExtra(
                    PackageInstaller.EXTRA_STATUS,
                    PackageInstaller.STATUS_FAILURE,
                )
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    ask(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java))
                    return
                }
                activity.unregisterReceiver(this)
                when (status) {
                    // The user kept the version they have.
                    PackageInstaller.STATUS_SUCCESS,
                    PackageInstaller.STATUS_FAILURE_ABORTED -> invoke.resolve()
                    else -> invoke.reject(
                        intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                            ?: "Android refused the update",
                    )
                }
            }
        }
        ContextCompat.registerReceiver(
            activity,
            receiver,
            IntentFilter(action),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        // Android adds the status to the intent, so it has to be mutable.
        val mutable =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        return PendingIntent.getBroadcast(
            activity,
            id,
            Intent(action).setPackage(activity.packageName),
            PendingIntent.FLAG_UPDATE_CURRENT or mutable,
        )
    }

    private fun ask(confirmation: Intent?) {
        if (resumed) {
            confirmation?.let(activity::startActivity)
        } else {
            question = confirmation
        }
    }
}
