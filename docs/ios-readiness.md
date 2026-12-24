# Samajh — iOS Readiness & Honest Constraints

**Status:** **Not yet built or downloadable.** No signed `.ipa` exists because this workspace has no macOS runner with signing credentials or an Apple Developer Program account.

## Prepared Configuration
- `mobile/package.json` includes `@capacitor/ios` (`com.samajh.app`).
- `mobile/capacitor.config.json` enables `limitsNavigationsToAppBoundDomains: true` and disables cleartext traffic.
- `.github/workflows/release-ios.yml` provides a manual `workflow_dispatch` macOS prep check (`npx cap sync ios`).

## Technical & Policy Constraints
1. **Browser engine:** Apple requires WKWebView (outside specific regional entitlements), so desktop Playwright automation cannot run inside an iOS app.
2. **Code signing & distribution:** Requires a paid **Apple Developer Program** membership ($99/year), Apple Distribution Certificate, Provisioning Profile, and App Store Connect / TestFlight submission.
3. **Updates:** iOS apps must update exclusively through the Apple App Store or TestFlight — never via self-downloading executable updates.
4. **Secure storage:** Future iOS builds should wrap Keychain storage via a Capacitor Keychain plugin with `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`.

## Remaining Requirements to Release on iOS
1. Apple Developer account + App ID `com.samajh.app`.
2. GitHub Actions secrets: `APPLE_CERT_P12_BASE64`, `APPLE_CERT_PASSWORD`, `APPLE_PROVISION_PROFILE_BASE64`, `APP_STORE_CONNECT_API_KEY`.
3. Real iPhone testing (camera, file picker, EN/HI/MR VoiceOver, WKWebView form guidance, Vault unlock).
