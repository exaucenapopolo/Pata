package com.pata.app;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PataSecurity")
public class PataSecurityPlugin extends Plugin {
    static final String PREFS = "PataSecurity";
    static final String KEY_ENABLED = "app_lock_enabled";
    private static final int AUTHENTICATORS =
        BiometricManager.Authenticators.BIOMETRIC_STRONG |
        BiometricManager.Authenticators.DEVICE_CREDENTIAL;

    private int getAuthenticationStatus() {
        return BiometricManager.from(getContext()).canAuthenticate(AUTHENTICATORS);
    }

    private void saveState(PluginCall call, boolean enabled, int status) {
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

    @PluginMethod
    public void getStatus(PluginCall call) {
        int status = getAuthenticationStatus();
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

        int status = getAuthenticationStatus();
        if (enabled && status != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("Configure d’abord une empreinte digitale ou un verrouillage sécurisé dans les paramètres Android.");
            return;
        }

        if (!enabled) {
            if (status != BiometricManager.BIOMETRIC_SUCCESS || getActivity() == null) {
                call.reject("Impossible de confirmer l’identité sur cet appareil. Le verrouillage reste activé.");
                return;
            }

            BiometricPrompt prompt = new BiometricPrompt(
                getActivity(),
                ContextCompat.getMainExecutor(getContext()),
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        saveState(call, false, status);
                    }

                    @Override
                    public void onAuthenticationError(int errorCode, CharSequence errorMessage) {
                        call.reject("Désactivation annulée : " + errorMessage);
                    }
                }
            );

            BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
                .setTitle("Confirmer la désactivation")
                .setSubtitle("Confirme avec ton empreinte ou le verrouillage de ton téléphone")
                .setAllowedAuthenticators(AUTHENTICATORS)
                .build();
            prompt.authenticate(promptInfo);
            return;
        }

        saveState(call, true, status);
    }
}
