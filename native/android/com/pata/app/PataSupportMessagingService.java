package com.pata.app;

import androidx.annotation.NonNull;
import com.google.firebase.messaging.RemoteMessage;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import java.util.Map;

/**
 * Keeps Capacitor's token/foreground callbacks and adds native RemoteInput
 * replies for support-chat messages delivered while the PWA WebView is asleep.
 */
public class PataSupportMessagingService extends MessagingService {
    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        super.onMessageReceived(remoteMessage);
        Map<String, String> data = remoteMessage.getData();
        if (data == null || !"support_chat".equals(data.get("source"))) return;

        String conversationId = data.get("conversationId");
        if (conversationId == null || !conversationId.matches("[A-Za-z0-9_-]{1,150}")) return;
        String title = data.get("title");
        String body = data.get("body");
        String replyToken = data.get("supportReplyToken");
        PataQuickCapturePlugin.showSupportReplyNotification(
            getApplicationContext(),
            title == null || title.trim().isEmpty() ? "Service client Pata" : title,
            body == null ? "Nous avons un message pour toi." : body,
            conversationId,
            replyToken == null ? "" : replyToken
        );
    }
}
