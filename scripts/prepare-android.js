const fs = require('fs');
const path = require('path');

const manifestPath = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
let manifest = fs.readFileSync(manifestPath, 'utf8');

const permissions = [
  '    <uses-permission android:name="android.permission.INTERNET" />',
  '    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />',
  '    <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />',
  '    <uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation" />',
  '    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />',
  '    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" android:maxSdkVersion="30" />',
  '    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
  '    <uses-feature android:name="android.hardware.bluetooth_le" android:required="true" />'
];

const missing = permissions.filter((line) => {
  const match = line.match(/android:name="([^"]+)"/);
  return !match || !manifest.includes(`android:name="${match[1]}"`);
});

if (missing.length > 0) {
  manifest = manifest.replace(
    '</manifest>',
    `\n${missing.join('\n')}\n</manifest>`
  );
  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Injected BLE permissions into AndroidManifest.xml:', missing.length);
} else {
  console.log('BLE permissions already present in AndroidManifest.xml');
}

// Keep screen on nicely and dark status bar? Leave default MainActivity untouched for reliability.
const stylesPath = path.join('android', 'app', 'src', 'main', 'res', 'values', 'styles.xml');
if (fs.existsSync(stylesPath)) {
  let styles = fs.readFileSync(stylesPath, 'utf8');
  if (!styles.includes('android:windowBackground')) {
    styles = styles.replace(
      '</style>',
      '    <item name="android:windowBackground">#0b0e16</item>\n    </style>'
    );
    fs.writeFileSync(stylesPath, styles, 'utf8');
  }
}
