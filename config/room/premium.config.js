// Bu dosyaya Premium auth'u eklenmez; burada üye listesi tutulmaz.
// Üyelik kaynağı: hb_identity.premium_memberships(uid, expires_at).
// Auth ile doğrulanan hesaptan girişte yüklenen oturum yetkisini okur.
// isPremiumAuth yalnız mevcut oyun kodu için uyumluluk fonksiyonudur.
// Bu odaya ait üyelik yönetimi: npm run premium -- grant AUTH GUN (supabase/README.md).
const { isSharedPremiumAuth } = require('../../src/services/shared-premium');
module.exports = { isPremiumAuth: isSharedPremiumAuth };
