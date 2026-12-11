package com.pata.app;

import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.Normalizer;
import java.util.Calendar;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Parse les confirmations MTN MoMo et Orange Money sans conserver le SMS brut. */
public final class PataMobileMoneyParser {
    private static final String CURRENCY = "(?:FCFA|F\\s*\\.?\\s*CFA|XAF|CFA|F)";
    private static final Pattern FAILURE = Pattern.compile(
        "(\\bechec\\b|\\bfailed\\b|\\brefuse\\b|\\bannule\\b|not completed|transaction rejetee|operation non aboutie)",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern PENDING = Pattern.compile(
        "(en cours de traitement|transaction en cours|operation en cours|\\bpending\\b|\\bprocessing\\b|transaction initiated|en attente de confirmation)",
        Pattern.CASE_INSENSITIVE
    );

    private PataMobileMoneyParser() {}

    public static JSONObject parse(String sender, String rawBody, long receivedAt) {
        if (rawBody == null || rawBody.trim().isEmpty()) return null;
        String body = rawBody.replaceAll("\\s+", " ").trim();
        String normalized = normalize(body);
        String source = normalize(String.valueOf(sender) + " " + body);
        if (FAILURE.matcher(normalized).find() || PENDING.matcher(normalized).find()) return null;

        String provider = detectProvider(source, normalize(sender));
        String event = detectEvent(normalized);
        if (provider == null || event == null || !hasCompletedTransactionEvidence(normalized, event)) return null;

        String transactionId = detectTransactionId(body);
        Integer amount = detectAmount(normalized);
        if (amount == null) return null;

        long timestamp = receivedAt > 0 ? receivedAt : System.currentTimeMillis();
        String stableTransactionId = transactionId == null
            ? stableFallbackId(normalized, timestamp)
            : transactionId;
        String hash = sha256(provider + ":" + stableTransactionId);
        if (hash.isEmpty()) return null;

        Calendar calendar = Calendar.getInstance();
        calendar.setTimeInMillis(timestamp);
        applyDateAndTime(calendar, body);

        JSONObject result = new JSONObject();
        try {
            result.put("provider", provider);
            result.put("transactionHash", hash);
            result.put("transactionIdPresent", transactionId != null);
            result.put("eventType", event);
            result.put("direction", "receive".equals(event) ? "income" : "withdrawal".equals(event) ? "withdrawal" : "expense");
            result.put("amount", amount);
            Double feeAmount = detectFeeAmount(normalized);
            if (feeAmount != null) result.put("feeAmount", feeAmount);
            Double newBalance = detectNewBalance(normalized);
            if (newBalance != null) result.put("newBalance", newBalance);
            result.put("date", String.format(Locale.ROOT, "%04d-%02d-%02d",
                calendar.get(Calendar.YEAR), calendar.get(Calendar.MONTH) + 1, calendar.get(Calendar.DAY_OF_MONTH)));
            result.put("time", String.format(Locale.ROOT, "%02d:%02d",
                calendar.get(Calendar.HOUR_OF_DAY), calendar.get(Calendar.MINUTE)));
            String counterparty = detectCounterparty(body);
            if (counterparty != null) result.put("counterparty", counterparty);
            String suggestedCategoryId = detectSuggestedCategory(normalized, event);
            if (suggestedCategoryId != null) result.put("suggestedCategoryId", suggestedCategoryId);
            return result;
        } catch (Exception error) {
            return null;
        }
    }

    private static String detectProvider(String source, String sender) {
        if (source.matches("(?s).*(orange\\s*(money|cash)|orange\\s*cm|omcm|orange-money|\\bom\\b).*")
            || sender.equals("om") || sender.contains("orange")) return "orange_money";
        if (source.matches("(?s).*(\\bmtn\\b|momo|mobile\\s*money|yello\\s*money|yel'lo).*")
            || (source.matches("(?s).*fapshi\\s*inc.*") && source.matches("(?s).*compte d'argent mobile.*"))
            || ((source.matches("(?s).*identifiant de transaction financiere.*") || source.matches("(?s).*financial transaction id.*")) && source.matches("(?s).*\\bxaf\\b.*"))) return "mtn_momo";
        return null;
    }


    private static String detectEvent(String text) {
        if (Pattern.compile("\\b(retrait|retirer|withdrawal|withdrawn|withdraw|cash\\s*out|cashout)\\b").matcher(text).find()) return "withdrawal";
        if (Pattern.compile("(paiement|payment|marchand|merchant|achat\\s+(reussi|effectue)|recharge|airtime|top.?up|achat\\s+(?:de\\s+)?credit|bill\\s+paid|facture\\s+payee)").matcher(text).find()) return "payment";
        if (Pattern.compile("(vous\\s+(avez\\s+recu|venez\\s+de\\s+recevoir)|transfert\\s+recu|recu\\s+de|reception\\s+de|compte.{0,25}credite|credit.{0,20}compte|depot\\s+(recu|effectue|confirme)|cash\\s*in|cashin|received|credited|incoming\\s+transfer)").matcher(text).find()) return "receive";
        if (Pattern.compile("(vous\\s+avez\\s+envoye|transfert\\s+(?:de.{0,100}vers|de\\s+[0-9][0-9\\s.,]*\\s*(?:fcfa|xaf|cfa|f)\\s+effectue|effectue|envoye|confirme)|effectue\\s+(un\\s+)?transfert|envoye\\s+(a|au|vers)|compte.{0,25}debite|debite.{0,20}compte|debit|debited|sent\\s+to|paid\\s+to|you\\s+sent|outgoing\\s+transfer|transaction\\s+de.{0,320}effectuee?\\s+par)").matcher(text).find()) return "send";
        return null;
    }

    private static boolean hasCompletedTransactionEvidence(String text, String event) {
        if ("receive".equals(event)) {
            return Pattern.compile("\\b(?:vous\\s+(?:avez\\s+recu|venez\\s+de\\s+recevoir)|transfert\\s+recu|depot\\s+(?:recu|effectue|confirme)|compte.{0,35}credite|credit.{0,20}compte|received|credited|cash\\s*in|cashin)\\b")
                .matcher(text).find();
        }
        if ("send".equals(event)) {
            return Pattern.compile("\\bvous\\s+avez\\s+envoye\\b|\\btransfert.{0,140}\\b(?:reussi|effectue|envoye|confirme)\\b|\\bcompte.{0,35}debite\\b|\\b(?:paid\\s+to|sent\\s+to|you\\s+sent|outgoing\\s+transfer)\\b|\\btransaction.{0,320}effectuee?\\s+par.{0,320}(?:terminee?\\s+avec\\s+succes|successfully|completed)\\b")
                .matcher(text).find();
        }
        if ("payment".equals(event)) {
            return Pattern.compile("\\bpaiement.{0,120}\\b(?:reussi|effectue|confirme|finalise|termine)\\b|\\b(?:payment|bill\\s+payment).{0,120}\\b(?:successful|completed|succeeded|paid)\\b|\\b(?:achat|purchase).{0,80}\\b(?:reussi|effectue|successful|completed)\\b|\\bvotre\\s+paiement.{0,120}\\ba\\s+ete\\s+(?:effectue|finalise)\\b|\\bbill\\s+paid\\b|\\btransaction.{0,160}\\b(?:effectuee?\\s+par.{0,120})?(?:terminee?\\s+avec\\s+succes|completed|successfully)\\b")
                .matcher(text).find();
        }
        if ("withdrawal".equals(event)) {
            return Pattern.compile("\\bretrait.{0,100}\\b(?:reussi|effectue|confirme)\\b|\\beffectue.{0,50}\\bretrait\\b|\\byou\\s+have\\s+withdrawn\\b|\\bwithdrawn.{0,80}\\b(?:from|account)\\b")
                .matcher(text).find();
        }
        return false;
    }

    private static String stableFallbackId(String normalizedText, long timestamp) {
        String input = normalizedText + "|" + timestamp;
        int hash = 0x811c9dc5;
        for (int index = 0; index < input.length(); index++) {
            hash ^= input.charAt(index);
            hash *= 0x01000193;
        }
        return "AUTO-" + timestamp + "-" + Integer.toUnsignedString(hash, 16);
    }

    private static Integer firstPositiveAmount(String text, Pattern pattern, int amountGroup) {
        Matcher matcher = pattern.matcher(text);
        while (matcher.find()) {
            Integer parsed = parseMoney(matcher.group(amountGroup));
            if (parsed != null) return parsed;
        }
        return null;
    }

    private static Integer detectAmount(String text) {
        String number = "([0-9]+(?:(?:[\\s\\u00a0][0-9]{3})|(?:[.,][0-9]{3}))*(?:[.,]00)?)";
        // Priorité au montant associé à la phrase qui confirme réellement l'opération.
        // Ne traverse pas une ponctuation de fin de phrase vers une publicité précédente.
        Pattern completedTransaction = Pattern.compile(
            "\\b(?:une\\s+)?transaction\\s+(?:de|of)\\s+" + number + "\\s*(?:" + CURRENCY + ")"
                + "(?:(?![.!?]\\s).){0,180}?\\b(?:s'est\\s+terminee?\\s+avec\\s+succes|terminee?\\s+avec\\s+succes|completed(?:\\s+successfully)?|successfully)\\b",
            Pattern.CASE_INSENSITIVE
        );
        Integer completedAmount = firstPositiveAmount(text, completedTransaction, 1);
        if (completedAmount != null) return completedAmount;

        Pattern[] authoritative = new Pattern[] {
            Pattern.compile("\\b(?:transfert|transfer)\\s+(?:(?:effectue|effectued)\\s+)?(?:de|of)\\s+" + number + "\\s*(?:" + CURRENCY + ")\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\b(?:une\\s+)?transaction\\s+(?:de|of)\\s+" + number + "\\s*(?:" + CURRENCY + ")\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\bmontant\\s+(?:(?:de\\s+)?(?:la\\s+)?transaction)\\s*[:#\\-]?\\s*" + number + "\\s*(?:" + CURRENCY + ")\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\b(?:votre\\s+)?paiement\\s+(?:de\\s+)?"+ number + "\\s*(?:" + CURRENCY + ")\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\b(?:you\\s+have\\s+withdrawn|withdrawn|withdrawal(?:\\s+(?:of|de))?|withdraw|retrait(?:\\s+(?:reussi|effectue))?|vous\\s+avez\\s+(?:recu|envoye)|recu|received)\\s+(?:de\\s+)?"+ number + "\\s*(?:" + CURRENCY + ")\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\b(?:depot|deposit)\\s+(?:de\\s+)?"+ number + "\\s*(?:" + CURRENCY + ")\\b", Pattern.CASE_INSENSITIVE)
        };
        for (Pattern pattern : authoritative) {
            Integer amount = firstPositiveAmount(text, pattern, 1);
            if (amount != null) return amount;
        }
        Pattern labeled = Pattern.compile(
            "\\b(?:montant(?:\\s+(?:de\\s+)?(?:la\\s+)?transaction)?|amount(?:\\s+(?:of\\s+)?(?:the\\s+)?transaction)?|somme|paiement|payment|prix|price)\\s*(?:[:#\\-])?\\s*(?:de\\s+)?"
                + number + "\\s*(?:" + CURRENCY + ")\\b",
            Pattern.CASE_INSENSITIVE
        );
        Integer labeledAmount = firstPositiveAmount(text, labeled, 1);
        if (labeledAmount != null) return labeledAmount;
        Pattern creditedCurrencyFirst = Pattern.compile(
            "\\b(?:compte|account).{0,35}\\b(?:credite|credited)\\s+(?:de\\s+)?(?:"
                + CURRENCY + ")\\s*" + number + "\\b",
            Pattern.CASE_INSENSITIVE
        );
        return firstPositiveAmount(text, creditedCurrencyFirst, 1);
    }


    private static Double detectNewBalance(String text) {
        String number = "([0-9]+(?:(?:[\\s\\u00a0][0-9]{3})|(?:[.,][0-9]{3}))*(?:[.,][0-9]{1,2})?)";
        Pattern pattern = Pattern.compile(
            "\\b(?:votre\\s+)?nouveau\\s+solde\\s*(?:est\\s*)?[:#\\-]?\\s*(?:" + CURRENCY + "\\s*)?" + number + "\\s*(?:" + CURRENCY + ")\\b",
            Pattern.CASE_INSENSITIVE
        );
        Matcher matcher = pattern.matcher(text);
        return matcher.find() ? parseFeeValue(matcher.group(1)) : null;
    }

    private static Double detectFeeAmount(String text) {
        String number = "([0-9]+(?:(?:[\\s\\u00a0][0-9]{3})|(?:[.,][0-9]{3}))*(?:[.,][0-9]{1,2})?)";
        Pattern[] patterns = new Pattern[] {
            Pattern.compile("\\b(?:les\\s+)?frais\\s+s'elevaient\\s+a\\s+(?:" + CURRENCY + "\\s*)?" + number + "\\s*(?:" + CURRENCY + ")\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\b(?:les\\s+)?frais\\s*[:#\\-]?\\s*(?:" + CURRENCY + ")\\s*" + number + "\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\b(?:les\\s+)?frais\\s*[:#\\-]?\\s*(?:" + CURRENCY + "\\s*)?" + number + "\\s*(?:" + CURRENCY + ")\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\bfees?\\s*(?:amounted\\s+to\\s*)?(?:" + CURRENCY + "\\s*)?" + number + "\\s*(?:" + CURRENCY + ")\\b", Pattern.CASE_INSENSITIVE)
        };
        for (Pattern pattern : patterns) {
            Matcher matcher = pattern.matcher(text);
            if (matcher.find()) {
                Double value = parseFeeValue(matcher.group(1));
                if (value != null) return value;
            }
        }
        return null;
    }

    private static Double parseFeeValue(String value) {
        if (value == null) return null;
        String compact = value.replaceAll("[\\s\\u00a0']", "");
        if (compact.isEmpty()) return null;
        if (compact.matches("[0-9]{1,3}(?:[.,][0-9]{3})+")) compact = compact.replaceAll("[.,]", "");
        else if (compact.matches("[0-9]+[.,][0-9]{1,2}")) compact = compact.replace(',', '.');
        else if (compact.matches(".*[.,].*")) return null;
        try {
            double amount = Double.parseDouble(compact);
            return Double.isFinite(amount) && amount >= 0 && amount <= 1000000000d
                ? Math.round(amount * 100d) / 100d : null;
        } catch (Exception error) { return null; }
    }


    private static Integer parseMoney(String value) {
        if (value == null) return null;
        String compact = value.replaceAll("[\\s\\u00a0']", "");
        if (compact.isEmpty()) return null;
        if (compact.matches("[0-9]+[.,][0-9]{1,2}")) {
            if (compact.matches(".*[.,]00$")) compact = compact.replaceAll("[.,]00$", "");
            else return null;
        }
        if (compact.matches("[0-9]{1,3}(?:[.,][0-9]{3})+")) compact = compact.replaceAll("[.,]", "");
        else if (compact.matches(".*[.,].*")) return null;
        try {
            long amount = Long.parseLong(compact);
            return amount > 0 && amount <= 1000000000L ? (int) amount : null;
        } catch (Exception error) {
            return null;
        }
    }

    private static String detectSuggestedCategory(String text, String event) {
        if ("payment".equals(event)
            && Pattern.compile("(airtime|recharge|top.?up|credit\\s+telephonique|credit\\s+telephone|achat\\s+(?:de\\s+)?credit|appel)")
                .matcher(text).find()) return "airtime";
        return null;
    }

    private static String detectTransactionId(String text) {
        Pattern[] patterns = new Pattern[] {
            Pattern.compile("\\b(?:identifiant\\s+de\\s+transaction(?:\\s+financi[eè]re)?|transaction\\s*(?:id|n[°o]|no\\.?|numero|number)|id\\s*(?:de\\s*)?(?:transaction|operation)?|r[eé]f(?:[.]?|érence)?|reference|code\\s*(?:de\\s*)?(?:transaction|operation)|n[°o]\\s*(?:transaction|operation))\\s*[:#\\-]?\\s*([A-Z0-9][A-Z0-9._/-]{3,58})", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\b((?:MP|BP|TX|OM|MTN)[A-Z0-9]{5,}(?:[.-][A-Z0-9]+){0,5})\\b", Pattern.CASE_INSENSITIVE)
        };
        for (Pattern pattern : patterns) {
            Matcher matcher = pattern.matcher(text);
            if (matcher.find()) {
                String value = matcher.group(1).replaceAll("[.,;:)]+$", "").trim();
                if (value.length() >= 5) return value;
            }
        }
        return null;
    }


    private static String detectCounterparty(String text) {
        Pattern[] patterns = new Pattern[] {
            Pattern.compile("(?:paiement\\s*(?:reussi|effectue|finalise)|payment\\s*(?:successful|completed))[.!,:-]\\s*([\\p{L}][\\p{L}'’ .-]{1,50})[.!,:-]\\s*(?:montant|transaction|somme)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("(?:paid\\s+to|paye?\\s+(?:a|au)|sent\\s+to)\\s+([\\p{L}][\\p{L}'’ _.-]{1,50}?)(?=\\s+via\\b|[,.;]|$)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("transfert\\s+de\\s+\\d{8,15}\\s+[\\p{L}][\\p{L}'’ .-]{1,40}\\s+vers\\s+\\d{8,15}\\s+([\\p{L}][\\p{L}'’ .-]{1,50}?)(?=\\s+reussi|[,.;]|$)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("depot\\s+effectue\\s+par\\s+\\d{8,15}\\s+([\\p{L}][\\p{L}'’ .-]{1,50}?)(?=\\s+to\\b|[,.;]|$)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("paiement\\s+([\\p{L}][\\p{L}'’ .-]{1,40}?)\\s+reussi\\s+par\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("paiement\\s+de\\s+[0-9][0-9\\s.,]*\\s*(?:fcfa|xaf|cfa)\\s+[aà]\\s+([\\p{L}][\\p{L}'’ .-]{1,40}?)(?:\\s*\\([^)]*\\))?\\s+[aà]\\s+et[eé]\\s+(?:effectu[eé]|finalis[eé]|r[eé]ussi)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("(?:vous\\s+(?:avez\\s+)?r[eé][cç]u|r[eé][cç]u|received)\\s+[0-9][0-9\\s.,]*\\s*(?:fcfa|xaf|cfa|f)\\s+(?:de|from)\\s+([\\p{L}][\\p{L}'’ .-]{1,50}?)(?=\\s*\\(|[,.;]|$)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("(?:r[eé][cç]u|received)\\s+(?:de|from)\\s+([\\p{L}][\\p{L}'’ .-]{1,50}?)(?=\\s*\\(|[,.;]|$)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("effectuee?\\s+par\\s+([\\p{L}][\\p{L}'’ _.-]{1,50}?)(?=\\s*\\(|[,.;]|$)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("transfert\\s+de\\s+[0-9][0-9\\s.,]*\\s*(?:fcfa|xaf|cfa|f)\\s+effectuee?\\s+avec\\s+succes\\s+a\\s+([\\p{L}][\\p{L}'’ .-]{1,50}?)(?=\\s*\\(|[,.;]|$)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("(?:envoye?\\s+(?:a|au|vers)|transfert\\s+vers|sent\\s+to)\\s+([\\p{L}][\\p{L}'’ .-]{1,50}?)(?=[,.;]|$)", Pattern.CASE_INSENSITIVE)
        };
        for (Pattern pattern : patterns) {
            Matcher matcher = pattern.matcher(text);
            if (!matcher.find()) continue;
            String value = matcher.group(1).trim().replaceAll("_", " ").replaceAll("\\s+", " ");
            if (value.length() < 2 || value.length() > 60 || value.matches("[0-9X+* .-]+")) continue;
            if (value.matches("(?i)(la somme|le montant|votre compte|votre solde|la transaction|un client|un marchand)")) continue;
            return value;
        }
        return null;
    }


    private static void applyDateAndTime(Calendar calendar, String text) {
        Matcher iso = Pattern.compile("\\b(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})\\b").matcher(text);
        Matcher local = Pattern.compile("\\b(\\d{1,2})[/-](\\d{1,2})[/-](\\d{2,4})\\b").matcher(text);
        Matcher transaction = Pattern.compile("\\b[A-Z]{2}(\\d{2})(\\d{2})(\\d{2})[.](\\d{2})(\\d{2})[.][A-Z0-9]+\\b", Pattern.CASE_INSENSITIVE).matcher(text);
        boolean hasTransactionStamp = transaction.find();
        try {
            if (iso.find()) {
                calendar.set(Calendar.YEAR, Integer.parseInt(iso.group(1)));
                calendar.set(Calendar.MONTH, Integer.parseInt(iso.group(2)) - 1);
                calendar.set(Calendar.DAY_OF_MONTH, Integer.parseInt(iso.group(3)));
            } else if (local.find()) {
                int year = Integer.parseInt(local.group(3));
                if (year < 100) year += year >= 70 ? 1900 : 2000;
                calendar.set(Calendar.YEAR, year);
                calendar.set(Calendar.MONTH, Integer.parseInt(local.group(2)) - 1);
                calendar.set(Calendar.DAY_OF_MONTH, Integer.parseInt(local.group(1)));
            } else if (hasTransactionStamp) {
                calendar.set(Calendar.YEAR, 2000 + Integer.parseInt(transaction.group(1)));
                calendar.set(Calendar.MONTH, Integer.parseInt(transaction.group(2)) - 1);
                calendar.set(Calendar.DAY_OF_MONTH, Integer.parseInt(transaction.group(3)));
            }
        } catch (Exception ignored) { }
        Matcher time = Pattern.compile("\\b([01]?\\d|2[0-3]):([0-5]\\d)\\b").matcher(text);
        if (time.find()) {
            calendar.set(Calendar.HOUR_OF_DAY, Integer.parseInt(time.group(1)));
            calendar.set(Calendar.MINUTE, Integer.parseInt(time.group(2)));
        } else if (hasTransactionStamp) {
            calendar.set(Calendar.HOUR_OF_DAY, Integer.parseInt(transaction.group(4)));
            calendar.set(Calendar.MINUTE, Integer.parseInt(transaction.group(5)));
        }
    }

    private static String normalize(String value) {
        return Normalizer.normalize(value == null ? "" : value, Normalizer.Form.NFD)
            .replaceAll("\\p{M}+", "")
            .toLowerCase(Locale.ROOT)
            .replace('’', '\'')
            .replaceAll("\\s+", " ")
            .trim();
    }

    private static String sha256(String value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder();
            for (byte item : digest) result.append(String.format(Locale.ROOT, "%02x", item & 0xff));
            return result.toString();
        } catch (Exception error) {
            return "";
        }
    }
}
