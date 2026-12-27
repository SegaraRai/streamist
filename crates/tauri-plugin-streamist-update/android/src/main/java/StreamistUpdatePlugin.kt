package app.streamist.update

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.Uri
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

    /** Pending system install confirmation intent, deferred until the activity is in the foreground. */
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
     * Opens the "Install unknown apps" permission screen if not already granted. Requesting it
     * upfront avoids Android dropping a committed APK session when the permission is enabled mid-install.
     */
    @Command
    fun allow(invoke: Invoke) {
        if (isAllowed()) {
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

    private fun isAllowed(): Boolean = activity.packageManager.canRequestPackageInstalls()

    /**
     * Installs the APK at `path` as an in-place upgrade of this app. Android verifies matching
     * package name, signing key, and non-downgrade version, then terminates this process to apply
     * the update. This command only returns if installation is cancelled or rejected.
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
        // Abandon any stale sessions left over from previous cancelled or ignored updates.
        for (session in installer.mySessions) {
            installer.abandonSession(session.sessionId)
        }
        val params = PackageInstaller.SessionParams(
            PackageInstaller.SessionParams.MODE_FULL_INSTALL,
        ).apply {
            // Reject APKs with a different package name, even if the user would confirm them.
            setAppPackageName(activity.packageName)
            setSize(apk.length())
            // User already initiated the update in-app (Android may still prompt for confirmation).
            setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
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

    /** Registers a broadcast receiver to resolve or reject `invoke` when PackageInstaller session `id` finishes. */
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
                    // User cancelled the install prompt; keep the current version without error.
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
        return PendingIntent.getBroadcast(
            activity,
            id,
            Intent(action).setPackage(activity.packageName),
            // Android adds the status to the intent, so it has to be mutable.
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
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
