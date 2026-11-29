package com.pata.app;

import android.content.Context;
import android.net.Uri;
import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

public class PataSupportReplyWorker extends Worker {
    private static final String API_URL = "https://www.pata-yam.site/api/support/messages";

    public PataSupportReplyWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    static void enqueue(Context context, String text, String conversationId, String replyToken, String ownerUid) {
        String cleanText = text == null ? "" : text.trim();
        String cleanConversationId = conversationId == null ? "" : conversationId.trim();
        String cleanOwnerUid = ownerUid == null ? "" : ownerUid.trim();
        if (cleanText.isEmpty() || cleanConversationId.isEmpty()) return;
        if (cleanOwnerUid.isEmpty()) {
            PataQuickCapturePlugin.showSupportReplyStatusNotification(
                context, cleanConversationId, "Ouvre Pata et reconnecte-toi pour répondre au support.");
            return;
        }

        String clientMessageId = UUID.randomUUID().toString().replace("-", "");
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        Data input = new Data.Builder()
            .putString("support_reply_text", cleanText.substring(0, Math.min(3000, cleanText.length())))
            .putString("support_reply_conversation_id", cleanConversationId)
            .putString("support_reply_token", replyToken == null ? "" : replyToken)
            .putString("support_reply_owner_uid", cleanOwnerUid)
            .putString("support_reply_client_message_id", clientMessageId)
            .build();
        OneTimeWorkRequest work = new OneTimeWorkRequest.Builder(PataSupportReplyWorker.class)
            .setInputData(input)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 20, TimeUnit.SECONDS)
            .build();
        WorkManager.getInstance(context).enqueueUniqueWork(
            "pata_support_reply_" + cleanConversationId,
            ExistingWorkPolicy.APPEND_OR_REPLACE,
            work
        );
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        String text = getInputData().getString("support_reply_text");
        String conversationId = getInputData().getString("support_reply_conversation_id");
        String ownerUid = getInputData().getString("support_reply_owner_uid");
        String replyToken = getInputData().getString("support_reply_token");
        String replyToken = getInputData().getString("support_reply_token");
        String clientMessageId = getInputData().getString("support_reply_client_message_id");

        if (text == null || text.trim().isEmpty() || conversationId == null || conversationId.trim().isEmpty()
            || clientMessageId == null || clientMessageId.isEmpty()) {
            return Result.failure();
        }

        PataQuickCaptureAuthStore.Session session = PataQuickCaptureAuthStore.read(context);
        if (session == null || ownerUid == null || !ownerUid.equals(session.uid)) {
            PataQuickCapturePlugin.showSupportReplyStatusNotification(
                context, conversationId, "Ouvre Pata et reconnecte-toi pour envoyer ta réponse.");
            return Result.failure();
        }

        try {
            String idToken = refreshFirebaseSession(context, session);
            JSONObject payload = new JSONObject();
            payload.put("conversationId", conversationId);
            payload.put("text", text.trim());
            payload.put("clientMessageId", clientMessageId);
            payload.put("supportReplyToken", replyToken == null ? "" : replyToken);
            payload.put("supportReplyToken", replyToken == null ? "" : replyToken);

            HttpResult response = postJson(API_URL, payload, idToken);
            if (response.status >= 200 && response.status < 300 && response.body.optBoolean("success", false)) {
                PataQuickCapturePlugin.showSupportReplyStatusNotification(
                    context, conversationId, "Ta réponse a été envoyée au service client.");
                return Result.success();
            }

            if (response.status == 401) {
                PataQuickCapturePlugin.showSupportReplyStatusNotification(
                    context, conversationId, "Reconnecte-toi à Pata pour envoyer ta réponse.");
                return Result.failure();
            }
            if (response.status >= 400 && response.status < 500) {
                PataQuickCapturePlugin.showSupportReplyStatusNotification(
                    context, conversationId,
                    shorten(response.body.optString("error", "La réponse n’a pas pu être envoyée."), 180));
                return Result.failure();
            }
            return Result.retry();
        } catch (AuthUnavailableException error) {
            PataQuickCapturePlugin.showSupportReplyStatusNotification(
                context, conversationId, "Ta session doit être actualisée. Ouvre Pata puis réessaie.");
            return Result.failure();
        } catch (IOException error) {
            return Result.retry();
        } catch (Exception error) {
            if (getRunAttemptCount() >= 4) {
                PataQuickCapturePlugin.showSupportReplyStatusNotification(
                    context, conversationId, "Connexion indisponible. Ouvre la conversation pour réessayer.");
            }
            return Result.retry();
        }
    }

    private static String refreshFirebaseSession(Context context, PataQuickCaptureAuthStore.Session session)
        throws IOException, AuthUnavailableException {
        String address = "https://securetoken.googleapis.com/v1/token?key=" + Uri.encode(session.apiKey);
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(address).openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(15000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            String form = "grant_type=refresh_token&refresh_token=" + Uri.encode(session.refreshToken);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(form.getBytes(StandardCharsets.UTF_8));
            }
            int status = connection.getResponseCode();
            JSONObject body = readJson(connection, status);
            if (status != 200) throw new AuthUnavailableException(body.optString("error", "refresh_failed"));
            String idToken = body.optString("id_token", "");
            String rotated = body.optString("refresh_token", session.refreshToken);
            String uid = body.optString("user_id", session.uid);
            if (idToken.isEmpty() || !session.uid.equals(uid)) {
                throw new AuthUnavailableException("invalid_firebase_session");
            }
            PataQuickCaptureAuthStore.updateRefreshToken(context, rotated);
            return idToken;
        } catch (Exception error) {
            if (error instanceof IOException) throw (IOException) error;
            if (error instanceof AuthUnavailableException) throw (AuthUnavailableException) error;
            throw new AuthUnavailableException("refresh_failed");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static HttpResult postJson(String address, JSONObject payload, String token) throws IOException {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(address).openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(30000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("Authorization", "Bearer " + token);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(payload.toString().getBytes(StandardCharsets.UTF_8));
            }
            int status = connection.getResponseCode();
            return new HttpResult(status, readJson(connection, status));
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static JSONObject readJson(HttpURLConnection connection, int status) throws IOException {
        InputStream stream = status >= 200 && status < 400 ? connection.getInputStream() : connection.getErrorStream();
        if (stream == null) return new JSONObject();
        try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            try { return new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8)); }
            catch (Exception malformed) { return new JSONObject(); }
        }
    }

    private static String shorten(String value, int max) {
        String text = value == null ? "" : value.trim();
        return text.length() <= max ? text : text.substring(0, max - 1) + "…";
    }

    private static final class HttpResult {
        final int status;
        final JSONObject body;
        HttpResult(int status, JSONObject body) { this.status = status; this.body = body; }
    }

    private static final class AuthUnavailableException extends Exception {
        AuthUnavailableException(String message) { super(message); }
    }
}
