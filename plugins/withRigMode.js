/* eslint-env node */
const { withAndroidManifest, withDangerousMod, withMainApplication } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const { registerAndroidPackage } = require('./utils/register-android-package');

/**
 * Rig mode (ZX70 build), Android side.
 *
 * - RigModeModule: lets JS store whether rig mode is on in SharedPreferences, where the boot
 *   receiver can read it (MMKV is not readable from a BroadcastReceiver before the app starts).
 * - RigBootReceiver: when the tablet finishes booting and rig mode is on, opens the app 45 seconds
 *   later (once the modem, GPS and Google services are up), which then goes straight to the rig
 *   status board.
 */

const PREFS_NAME = 'resgrid_rig_mode';

const MODULE_KT = `package {{PACKAGE_NAME}}

import android.content.Context
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class RigModeModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName(): String = "RigModeModule"

    @ReactMethod
    fun setAutoStart(enabled: Boolean, promise: Promise) {
        try {
            reactApplicationContext
                .getSharedPreferences("${PREFS_NAME}", Context.MODE_PRIVATE)
                .edit()
                .putBoolean("auto_start", enabled)
                .apply()
            promise.resolve(enabled)
        } catch (e: Exception) {
            promise.reject("RIG_MODE_ERROR", e)
        }
    }

    @ReactMethod
    fun getAutoStart(promise: Promise) {
        try {
            promise.resolve(
                reactApplicationContext
                    .getSharedPreferences("${PREFS_NAME}", Context.MODE_PRIVATE)
                    .getBoolean("auto_start", false)
            )
        } catch (e: Exception) {
            promise.reject("RIG_MODE_ERROR", e)
        }
    }
}
`;

const PACKAGE_KT = `package {{PACKAGE_NAME}}

import android.view.View
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ReactShadowNode
import com.facebook.react.uimanager.ViewManager

class RigModePackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return listOf(RigModeModule(reactContext))
    }

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<View, ReactShadowNode<*>>> {
        return emptyList()
    }
}
`;

const RECEIVER_KT = `package {{PACKAGE_NAME}}

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.util.Log

/**
 * Opens the app after the tablet boots when rig mode is on. The launch waits BOOT_LAUNCH_DELAY_MS
 * after boot instead of firing at once: opening it the instant boot finished crashed it on the ZX70,
 * while the cellular modem, GPS and Google services were all still starting.
 */
class RigBootReceiver : BroadcastReceiver() {
    companion object {
        private const val TAG = "RigBootReceiver"
        private const val BOOT_LAUNCH_DELAY_MS = 45_000L
        private const val REQUEST_CODE = 7091
    }

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != "android.intent.action.QUICKBOOT_POWERON") {
            return
        }
        val enabled = context.getSharedPreferences("${PREFS_NAME}", Context.MODE_PRIVATE).getBoolean("auto_start", false)
        if (!enabled) {
            return
        }
        try {
            val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
            launch.putExtra("rigModeBoot", true)
            var flags = PendingIntent.FLAG_UPDATE_CURRENT
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags = flags or PendingIntent.FLAG_IMMUTABLE
            }
            val pending = PendingIntent.getActivity(context, REQUEST_CODE, launch, flags)
            val alarms = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val at = SystemClock.elapsedRealtime() + BOOT_LAUNCH_DELAY_MS
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarms.canScheduleExactAlarms()) {
                alarms.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pending)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pending)
            } else {
                alarms.setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pending)
            }
            Log.i(TAG, "Rig mode is on: opening the app " + (BOOT_LAUNCH_DELAY_MS / 1000) + "s after boot")
        } catch (e: Exception) {
            Log.w(TAG, "Could not schedule opening the app after boot", e)
        }
    }
}
`;

function resolveBasePackageName(projectRoot, fallback = 'com.resgrid.unit') {
  const namespaceRegex = /namespace\s*(?:=)?\s*['"]([^'"]+)['"]/;
  for (const file of ['build.gradle', 'build.gradle.kts']) {
    const gradlePath = path.join(projectRoot, 'android', 'app', file);
    if (fs.existsSync(gradlePath)) {
      const match = fs.readFileSync(gradlePath, 'utf-8').match(namespaceRegex);
      if (match) return match[1];
    }
  }
  return fallback;
}

const withRigMode = (config) => {
  // 1. Native sources
  config = withDangerousMod(config, [
    'android',
    async (config) => {
      const projectRoot = config.modRequest.projectRoot;
      const packageName = resolveBasePackageName(projectRoot);
      const srcPath = path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', packageName.replace(/\./g, '/'));
      fs.mkdirSync(srcPath, { recursive: true });
      const files = { 'RigModeModule.kt': MODULE_KT, 'RigModePackage.kt': PACKAGE_KT, 'RigBootReceiver.kt': RECEIVER_KT };
      for (const [name, template] of Object.entries(files)) {
        fs.writeFileSync(path.join(srcPath, name), template.replace(/\{\{PACKAGE_NAME\}\}/g, packageName));
        console.log(`[withRigMode] Created ${name}`);
      }
      return config;
    },
  ]);

  // 2. Boot receiver in the manifest (RECEIVE_BOOT_COMPLETED is already requested by the app)
  config = withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    const application = manifest.application && manifest.application[0];
    if (!application) {
      throw new Error('[withRigMode] AndroidManifest has no <application>');
    }
    // The receiver's class lives in the Kotlin package the sources are written to (the gradle
    // namespace, com.resgrid.unit), not the app ID (com.mjsff4.resgridunit). Naming it by the app ID
    // made Android crash at every boot with ClassNotFoundException.
    const basePackageName = resolveBasePackageName(config.modRequest.projectRoot);
    const receiverName = `${basePackageName}.RigBootReceiver`;
    application.receiver = application.receiver || [];
    if (!application.receiver.some((r) => r.$ && r.$['android:name'] === receiverName)) {
      application.receiver.push({
        $: { 'android:name': receiverName, 'android:enabled': 'true', 'android:exported': 'true' },
        'intent-filter': [
          {
            action: [{ $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } }, { $: { 'android:name': 'android.intent.action.QUICKBOOT_POWERON' } }],
          },
        ],
      });
    }
    const permissions = manifest['uses-permission'] || [];
    if (!permissions.some((p) => p.$ && p.$['android:name'] === 'android.permission.RECEIVE_BOOT_COMPLETED')) {
      permissions.push({ $: { 'android:name': 'android.permission.RECEIVE_BOOT_COMPLETED' } });
      manifest['uses-permission'] = permissions;
    }
    return config;
  });

  // 3. Register the package
  config = withMainApplication(config, (config) => {
    const basePackageName = resolveBasePackageName(config.modRequest.projectRoot);
    config.modResults.contents = registerAndroidPackage(config.modResults.contents, basePackageName, 'RigModePackage');
    return config;
  });

  return config;
};

module.exports = withRigMode;
