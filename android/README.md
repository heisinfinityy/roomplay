# ROOMPLAY for Android

A small app that opens the ROOMPLAY site in full screen through Chrome (a Trusted Web Activity). All features live on the site, so the app itself rarely changes.

- `AndroidManifest.xml` and `res/` are the whole app. The code comes from Google's open-source libraries `androidbrowserhelper` 2.5.0 and `androidx.browser` 1.4.0.
- The site address is in `AndroidManifest.xml` (twice) and `res/values/values.xml`.
- `web/public/.well-known/assetlinks.json` holds the fingerprint of the signing key. Without a match, Chrome shows an address bar.
- The signing key is not in this repository. An APK signed with a different key needs its fingerprint added to that file, and the old app must be removed before installing it.
