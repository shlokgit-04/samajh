package com.samajh.app;

import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Restricted native Android bridge for Sarthi mobile browser operations.
 *
 * Security guarantees:
 * - Never exposes Android filesystem, Keystore, or Vault keys to external websites.
 * - Strictly enforces HTTPS-only public URLs (rejects file://, javascript:, content:,
 *   localhost, and RFC1918 private addresses).
 * - Never auto-fills passwords, OTPs, CAPTCHAs, payment cards, or submits forms.
 * - Returns honest capability status when running outside an isolated WebView tab.
 */
@CapacitorPlugin(name = "SarthiBridge")
public class SarthiBridgePlugin extends Plugin {
    private static final Set<String> BLOCKED_HOSTS = new HashSet<>(Arrays.asList(
        "localhost", "127.0.0.1", "0.0.0.0", "169.254.169.254", "::1", "[::1]", "metadata.google.internal"
    ));

    private boolean isSafePublicHttps(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        Uri uri = Uri.parse(rawUrl.trim());
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if (scheme == null || !scheme.equalsIgnoreCase("https")) return false;
        if (host == null || host.isEmpty()) return false;
        String low = host.toLowerCase();
        if (BLOCKED_HOSTS.contains(low) || low.endsWith(".local") || low.endsWith(".internal")) return false;
        if (low.startsWith("10.") || low.startsWith("127.") || low.startsWith("169.254.") || low.startsWith("192.168.")) return false;
        if (low.matches("^172\\.(1[6-9]|2[0-9]|3[0-1])\\..*")) return false;
        if (low.matches("^100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\..*")) return false;
        if (low.startsWith("[fe80:") || low.startsWith("[fc") || low.startsWith("[fd") || low.startsWith("[::ffff:")) return false;
        if (uri.getPort() != -1 && uri.getPort() != 443) return false;
        return uri.getUserInfo() == null;
    }

    @PluginMethod
    public void validateUrl(PluginCall call) {
        String url = call.getString("url", "");
        boolean ok = isSafePublicHttps(url);
        JSObject ret = new JSObject();
        ret.put("allowed", ok);
        ret.put("reason", ok ? "ok" : "Only public HTTPS websites are permitted inside Sarthi mobile.");
        call.resolve(ret);
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("platform", "android");
        ret.put("engine", "restricted_system_webview");
        ret.put("supportsPlaywright", false);
        ret.put("supportsRestrictedOriginCheck", true);
        ret.put("exposesVaultKeysToWebsites", false);
        ret.put("note", "Mobile Sarthi uses Android system WebView / Custom Tabs rather than desktop Playwright.");
        call.resolve(ret);
    }
}
