const CORRECTIONS = [
  [/\bslt\b/gi, 'salut'], [/\bbjr\b/gi, 'bonjour'], [/\bsa va\b/gi, 'ça va'],
  [/\bcest\b/gi, 'c’est'], [/\bjai\b/gi, 'j’ai'], [/\bj ai\b/gi, 'j’ai'],
  [/\bparceque\b/gi, 'parce que'], [/\bs il vous plait\b/gi, 's’il vous plaît'],
  [/\bsvp\b/gi, 's’il vous plaît'], [/\bstp\b/gi, 's’il vous plaît'],
  [/\bmerci davance\b/gi, 'merci d’avance'], [/\ba bientot\b/gi, 'à bientôt'],
  [/\bdesoler\b/gi, 'désolé'], [/\bprobleme\b/gi, 'problème'], [/\brecu\b/gi, 'reçu'],
  [/\bconnexion internet\b/gi, 'connexion Internet'], [/\bwhatsapp\b/gi, 'WhatsApp'],
  [/\bfacebook\b/gi, 'Facebook'], [/\btiktok\b/gi, 'TikTok'], [/\baujourd hui\b/gi, 'aujourd’hui'],
];
export const SUPPORT_REWRITE_OPTIONS = Object.freeze([
  { id: 'correct', label: 'Corriger' },
  { id: 'professional', label: 'Professionnel' },
  { id: 'friendly', label: 'Chaleureux' },
  { id: 'simple', label: 'Simple' },
  { id: 'short', label: 'Court' },
  { id: 'detailed', label: 'Détaillé' },
  { id: 'promotional', label: 'Convaincant' },
  { id: 'summary', label: 'Résumé' },
]);
function tidy(text) {
  let value = String(text || '').replace(/\r\n?/g, '\n')
    .split('\n').map((line) => line.replace(/[ \t]+/g, ' ').replace(/\s+([,.;!?])/g, '$1').trim())
    .join('\n').replace(/([,;!?])(?=\S)/g, '$1 ').replace(/[ \t]{2,}/g, ' ').trim();
  value = value.replace(/^([a-zà-ÿ])/u, (letter) => letter.toLocaleUpperCase('fr-FR'));
  value = value.replace(/([.!?]\s+)([a-zà-ÿ])/gu, (_, punctuation, letter) => punctuation + letter.toLocaleUpperCase('fr-FR'));
  if (value && !/[.!?…]$/.test(value)) value += '.';
  return value;
}
function correctFrench(text) {
  let value = String(text || '').trim();
  for (const [pattern, replacement] of CORRECTIONS) value = value.replace(pattern, replacement);
  value = value.replace(/\bje sais pas\b/gi, 'je ne sais pas')
    .replace(/\bj’ai pas\b/gi, 'je n’ai pas').replace(/\bj'ai pas\b/gi, 'je n’ai pas')
    .replace(/\s{2,}/g, ' ');
  return tidy(value);
}
function applyRules(text, pairs) {
  let value = text;
  for (const [pattern, replacement] of pairs) value = value.replace(pattern, replacement);
  return value;
}
function formalizeFrench(text) {
  let value = String(text || '').trim()
    .replace(/^\s*(salut|slt|coucou|bjr|hello)\b[,\s!]*/i, 'Bonjour, ');
  value = applyRules(value, [
    [/\btu peux nous envoyer\b/gi, 'pourriez-vous nous transmettre'],
    [/\btu peux m’envoyer\b/gi, 'pourriez-vous me transmettre'],
    [/\btu peux m'envoyer\b/gi, 'pourriez-vous me transmettre'],
    [/\btu peux me donner\b/gi, 'pourriez-vous me communiquer'],
    [/\btu peux me dire\b/gi, 'pourriez-vous me préciser'],
    [/\btu peux\b/gi, 'vous pouvez'], [/\btu pourrais\b/gi, 'vous pourriez'],
    [/\btu dois\b/gi, 'vous devez'], [/\btu veux\b/gi, 'vous souhaitez'],
    [/\btu as\b/gi, 'vous avez'], [/\btu es\b/gi, 'vous êtes'], [/\btu vas\b/gi, 'vous allez'],
    [/\bton\b/gi, 'votre'], [/\bta\b/gi, 'votre'], [/\btes\b/gi, 'vos'], [/\btoi\b/gi, 'vous'],
    [/\bje vais te\b/gi, 'je vais vous'], [/\bje te\b/gi, 'je vous'],
    [/\bte contacter\b/gi, 'vous contacter'], [/\bte répondre\b/gi, 'vous répondre'],
    [/\bon ne peut pas\b/gi, 'nous ne pouvons pas'], [/\bon peut pas\b/gi, 'nous ne pouvons pas'],
    [/\bon va\b/gi, 'nous allons'], [/\bon peut\b/gi, 'nous pouvons'], [/\bon a\b/gi, 'nous avons'],
    [/\bje ne sais pas\b/gi, 'je ne dispose pas de cette information pour le moment'],
    [/\bje vais voir (?:ça|cela)\b/gi, 'je vais vérifier ce point'],
    [/\bje vais regarder (?:ça|cela|ce point)\b/gi, 'je vais examiner ce point'],
    [/\bje regarde (?:ça|cela)\b/gi, 'je vais examiner ce point'],
    [/\bje te reviens\b/gi, 'je reviendrai vers vous'],
    [/\bje reviens vers toi\b/gi, 'je reviendrai vers vous'],
    [/\bje vais te tenir au courant\b/gi, 'je vous tiendrai informé de la suite'],
    [/\bça marche\b/gi, 'c’est bien noté'], [/\bpas de souci\b/gi, 'aucun problème'],
    [/\bt’inquiète pas\b/gi, 'ne vous inquiétez pas'], [/\bt'inquiète pas\b/gi, 'ne vous inquiétez pas'],
    [/\battends un peu\b/gi, 'merci de patienter un instant'], [/\battends\b/gi, 'merci de patienter'],
    [/\benvoie-moi\b/gi, 'veuillez me transmettre'], [/\bdonne-moi\b/gi, 'veuillez me communiquer'],
    [/\bdis-moi\b/gi, 'pourriez-vous me préciser'], [/\bje peux pas\b/gi, 'je ne peux pas'],
    [/\bdu coup\b/gi, 'par conséquent'],
  ]);
  return tidy(value.replace(/\bça\b/gi, 'cela'));
}
function withGreeting(text) {
  const value = String(text || '').trim();
  return /^(bonjour|bonsoir|madame|monsieur)\b/i.test(value)
    ? value : 'Bonjour, ' + value.charAt(0).toLocaleLowerCase('fr-FR') + value.slice(1);
}
function distinctSentences(text) {
  return [...new Set(String(text || '').split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean))];
}
function shorten(text, maximum = 48) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  return words.length <= maximum ? tidy(words.join(' ')) : tidy(words.slice(0, maximum).join(' ').replace(/[,.!?;:]?$/, '') + '…');
}
function firstSafeParaphrase(text, pairs) {
  for (const [pattern, replacement] of pairs) if (pattern.test(text)) return text.replace(pattern, replacement);
  return text;
}
function professionalRewrite(text) {
  let value = applyRules(formalizeFrench(text), [
    [/\bmerci pour votre message\b/gi, 'nous vous remercions pour votre message'],
    [/\bmerci pour votre retour\b/gi, 'nous vous remercions pour votre retour'],
    [/\bvotre demande est bien reçue\b/gi, 'nous confirmons la bonne réception de votre demande'],
    [/\bnous avons bien reçu votre demande\b/gi, 'votre demande nous est bien parvenue'],
    [/\bc’est bien noté\b/gi, 'nous avons bien pris note de votre message'],
    [/\bje vais vérifier\b/gi, 'nous allons vérifier'],
    [/\bje vais examiner\b/gi, 'nous allons examiner'],
    [/\bproblème\b/gi, 'difficulté'],
    [/\bje comprends\b/gi, 'nous comprenons'],
  ]);
  value = withGreeting(value);
  if (value.toLocaleLowerCase('fr-FR') === String(text || '').trim().toLocaleLowerCase('fr-FR')) {
    value = firstSafeParaphrase(value, [
      [/\bvotre demande\b/i, 'votre sollicitation'], [/\bvotre message\b/i, 'votre demande'],
      [/\bproblème\b/i, 'difficulté'], [/\binformation\b/i, 'précision'],
      [/\bfaire\b/i, 'effectuer'], [/\bvoir\b/i, 'examiner'],
    ]);
  }
  return tidy(value);
}
export function reformulateSupportMessage(input, style = 'correct') {
  const original = String(input || '').trim();
  if (!original) return '';
  const corrected = correctFrench(original);
  switch (style) {
    case 'professional':
      return professionalRewrite(corrected);
    case 'friendly':
      return tidy(withGreeting(applyRules(formalizeFrench(corrected), [
        [/\bnous vous remercions\b/gi, 'merci beaucoup'], [/\bveuillez\b/gi, 'merci de bien vouloir'],
        [/\bproblème\b/gi, 'difficulté'], [/\bimmédiatement\b/gi, 'dès que possible'],
      ])));
    case 'simple':
      return tidy(applyRules(formalizeFrench(corrected), [
        [/\bnéanmoins\b/gi, 'mais'], [/\bcependant\b/gi, 'mais'],
        [/\bprocéder à(?=\s|$)/gi, 'faire'], [/\beffectuer\b/gi, 'faire'],
        [/\bau préalable\b/gi, 'avant'], [/\bdans les meilleurs délais\b/gi, 'rapidement'],
        [/\bultérieurement\b/gi, 'plus tard'], [/\bconformément à\b/gi, 'selon'],
        [/\bveuillez\b/gi, 'merci de'], [/\bnécessaire\b/gi, 'utile'],
        [/\btransmettre\b/gi, 'envoyer'], [/\bcommuniquer\b/gi, 'indiquer'],
      ]));
    case 'short': {
      const compact = formalizeFrench(corrected)
        .replace(/\b(en fait|juste|simplement|je voulais vous informer que|je tiens à vous préciser que)\b[, ]*/gi, '')
        .replace(/\b(nous allons procéder à|nous devons procéder à)\b/gi, 'nous allons faire')
        .replace(/\s+/g, ' ');
      return shorten(compact, 42);
    }
    case 'detailed': {
      const formal = withGreeting(formalizeFrench(corrected));
      const exact = [
        [/^bonjour,\s*votre demande est bien reçue\.?$/i, 'Bonjour, nous confirmons la bonne réception de votre demande. Nous vous remercions pour les informations transmises.'],
        [/^bonjour,\s*nous avons bien reçu votre demande\.?$/i, 'Bonjour, votre demande nous est bien parvenue. Nous vous remercions de nous avoir contactés.'],
        [/^bonjour,\s*merci de patienter\.?$/i, 'Bonjour, nous vous remercions de patienter pendant que ce point est vérifié.'],
        [/^bonjour,\s*nous allons vérifier(?: ce point| cela)?\.?$/i, 'Bonjour, nous allons procéder aux vérifications nécessaires afin de clarifier ce point.'],
        [/^bonjour,\s*je vais vérifier(?: ce point| cela)?\.?$/i, 'Bonjour, je vais examiner ce point avec attention afin de vous apporter une réponse précise.'],
        [/^bonjour,\s*le paiement est reçu\.?$/i, 'Bonjour, nous confirmons la réception de votre paiement.'],
        [/^bonjour,\s*le paiement a été reçu\.?$/i, 'Bonjour, nous confirmons que votre paiement a bien été reçu.'],
      ];
      for (const [pattern, replacement] of exact) if (pattern.test(formal)) return tidy(formal.replace(pattern, replacement));
      return tidy(firstSafeParaphrase(formal, [
        [/\bvotre demande\b/i, 'la demande que vous nous avez adressée'],
        [/\bvotre paiement\b/i, 'le paiement que vous avez effectué'],
        [/\bce point\b/i, 'cet élément de votre demande'],
        [/\bvérifier\b/i, 'examiner avec attention'],
      ]));
    }
    case 'promotional':
      return tidy(withGreeting(applyRules(formalizeFrench(corrected), [
        [/\bmerci de nous contacter\b/gi, 'n’hésitez pas à prendre contact avec notre équipe'],
        [/\bcontactez-nous\b/gi, 'notre équipe reste à votre disposition'],
        [/\bvous pouvez\b/gi, 'vous avez la possibilité de'],
        [/\bsi vous voulez\b/gi, 'pour profiter de cette possibilité'],
        [/\bje vous conseille\b/gi, 'nous vous recommandons'],
      ])));
    case 'summary':
      return shorten(distinctSentences(formalizeFrench(corrected)).slice(0, 2).join(' ') || corrected, 48);
    case 'correct':
    default:
      return corrected;
  }
}
