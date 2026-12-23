/* Samajh MV3 Extension Service Worker — stateless minimal lifecycle only.
 * Holds zero passphrases, zero VMKs, zero plaintext fields, and zero broad permissions. */

chrome.runtime.onInstalled.addListener(() => {
  // Intentionally empty: all cryptographic decryption and consent happen strictly
  // inside the user-opened popup memory, and content scripts run on activeTab demand.
});
