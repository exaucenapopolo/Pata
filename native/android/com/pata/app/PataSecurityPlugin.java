package com.pata.app;

import androidx.biometric.BiometricManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PataSecurity")
public class PataSecurityPlugin extends Plugin {
    static final String PREFS = "PataSecurity";
    static final String KEY_ENABLED = "app_lock_enabled";

    @PluginMethod
    public void getStatus(PluginCall call) {
        int status = BiometricManager.from(getContext()).canAuthenticate(
            BiometricManager.Authenticators.BIOMETRIC_STRONG |
            BiometricManager.Authenticators.DEVICE_CREDENTIAL
        );
        JSObject response = new JSObject();
        response.put("available", status == BiometricManager.BIOMETRIC_SUCCESS);
        response.put("enabled", getContext().getSharedPreferences(PREFS, 0).getBoolean(KEY_ENABLED, false));
        response.put("status", status);
        call.resolve(response);
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        Boolean enabled = call.getBoolean("enabled");
        if (enabled == null) {
            call.reject("Le paramètre enabled est obligatoire.");
            return;
        }

        int status = BiometricManager.from(getContext()).canAuthenticate(
            BiometricManager.Authenticators.BIOMETRIC_STRONG |
            BiometricManager.Authenticators.DEVICE_CREDENTIAL
        );
        if (enabled && status != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("Configure d’abord une empreinte digitale ou un verrouillage sécurisé dans les paramètres Android.");
            return;
        }

        getContext().getSharedPreferences(PREFS, 0).edit()
            .putBoolean(KEY_ENABLED, enabled)
            .apply();

        JSObject response = new JSObject();
        response.put("available", status == BiometricManager.BIOMETRIC_SUCCESS);
        response.put("enabled", enabled);
        response.put("status", status);
        call.resolve(response);

        if (enabled && getActivity() instanceof MainActivity) {
            getActivity().runOnUiThread(() -> ((MainActivity) getActivity()).requestAppLock());
        }
    }
}
