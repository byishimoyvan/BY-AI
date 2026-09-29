import { BYAIRuntime } from '@by-ai-lab/runtime';
import { existsSync } from 'fs';
import path from 'path';

/**
 * `byai mobile` — Android companion app management.
 *
 *   status        honest snapshot: project present, toolchain, relay, devices
 *   build         try to build the APK with Gradle (fails honestly when the
 *                 Android toolchain is not installed; never fakes success)
 *   instructions  how to build + install BY-AI.apk on a real phone
 *   pair          create a single-use pairing code (alias of companion test-pairing)
 *   devices       list paired phones (alias of companion devices)
 */
export async function mobileCommand(runtime: BYAIRuntime, args: string[]): Promise<void> {
  const sub = (args[0] ?? 'status').trim();
  const log = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  const projectRoot = path.resolve(__dirname, '..', '..', '..');
  const androidDir = path.join(projectRoot, 'mobile', 'android');

  if (sub === 'build') {
    if (!existsSync(path.join(androidDir, 'gradlew.bat')) && !existsSync(path.join(androidDir, 'gradlew'))) {
      log('The Android project has no Gradle wrapper yet. Install JDK 17+ and Android Studio,');
      log(`then run 'gradle wrapper' inside ${androidDir}.`);
      log('Run `byai mobile instructions` for the full setup.');
      process.exitCode = 1;
      return;
    }
    log('Running Gradle assembleDebug (this needs JDK 17+ and the Android SDK)...');
    const { spawnSync } = await import('child_process');
    const gradlew = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';
    const result = spawnSync(path.join(androidDir, gradlew), ['assembleDebug', '--no-daemon'], {
      cwd: androidDir,
      stdio: 'inherit',
    });
    if (result.error || result.status !== 0) {
      log('APK build FAILED. Install the Android toolchain and try again — BY AI never reports an APK as built unless it really was.');
      process.exitCode = 1;
      return;
    }
    log('APK built: mobile/android/app/build/outputs/apk/debug/app-debug.apk');
    return;
  }

  if (sub === 'instructions') {
    log('HOW TO BUILD AND INSTALL BY-AI.apk');
    log('');
    log('1. One-time toolchain install on this PC:');
    log('   - Install JDK 17+ (e.g. Eclipse Temurin) and Android Studio (or command-line tools).');
    log('   - Let Android Studio install the SDK, then set ANDROID_HOME to %LOCALAPPDATA%\\Android\\Sdk.');
    log('   - Add a platform + build-tools: sdkmanager "platforms;android-34" "build-tools;34.0.0".');
    log('');
    log('2. Build the APK:');
    log(`   cd "${androidDir}"`);
    log('   gradle wrapper            (first time only)');
    log('   gradlew assembleDebug     -> app/build/outputs/apk/debug/app-debug.apk');
    log('   gradlew assembleRelease   -> signed release when a keystore is configured');
    log('   Or from the project root: npm run mobile:build');
    log('');
    log('3. Install on your phone:');
    log('   - USB debugging: enable Developer options, plug in, then: adb install -r app-debug.apk');
    log('   - Manual: copy the APK to the phone and open it (allow "install unknown apps").');
    log('');
    log('4. Pair with this PC:');
    log('   - Start the relay:  npm run relay:dev');
    log('   - Pair the desktop: byai companion pair-desktop http://<PC-LAN-IP>:8787');
    log('   - Create a code:    byai pair   (or the desktop UI: PAIR NEW PHONE)');
    log('   - In the app: enter the code -> approve the NEW DEVICE REQUEST on the PC.');
    return;
  }

  if (sub === 'pair') {
    const pairing = await runtime.companion.createPairing();
    log('PAIRING CODE (single use, expires in 10 minutes):');
    log(`  ${pairing.code}`);
    if (pairing.relayBacked) {
      log(`Claim it in the BY AI mobile app (or ${pairing.relayBaseUrl}) and approve the NEW DEVICE REQUEST on this PC.`);
    } else {
      log('NOTE: no relay is configured, so this code is LOCAL ONLY. Run `byai companion pair-desktop <relay-url>` first.');
    }
    return;
  }

  if (sub === 'devices') {
    const state = runtime.companion.getState();
    if (!state.devices.length) {
      log('No phones paired yet. Create a code with `byai pair`.');
      return;
    }
    for (const d of state.devices) {
      log(`${d.name}  [${d.platform}]  ${d.deviceId}  paired ${d.pairedAt}`);
    }
    return;
  }

  // status (default)
  const state = runtime.companion.getState();
  log('MOBILE COMPANION STATUS');
  log(`  android project : ${existsSync(androidDir) ? 'PRESENT (mobile/android)' : 'NOT FOUND'}`);
  log(`  gradle wrapper  : ${existsSync(path.join(androidDir, 'gradlew.bat')) || existsSync(path.join(androidDir, 'gradlew')) ? 'PRESENT' : 'NOT GENERATED (needs JDK 17 + `gradle wrapper`)'}`);
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
  log(`  android sdk     : ${sdk || 'NOT CONFIGURED (set ANDROID_HOME)'}`);
  log(`  apk             : NOT BUILT until Gradle succeeds on a machine with the Android toolchain`);
  log(`  relay           : ${state.relayUrl ?? 'NOT CONFIGURED'}`);
  log(`  connection      : ${state.connection}`);
  log(`  paired phones   : ${state.devices.length}`);
  for (const d of state.devices) log(`    - ${d.name} (${d.platform})`);
  log('');
  log('Build/install steps: byai mobile instructions');
}
