# PostgreSQL

[Tüm sağlayıcılar ve ortak kurulum](../database/README.md)

PostgreSQL 14 veya üzeri için bağımsız bağlantı:

```dotenv
DATABASE_PROVIDER=postgres
DATABASE_URL=postgresql://ufeg_user:PAROLA@127.0.0.1:5432/ufeg_bot
DATABASE_TLS=false
DATABASE_ENCRYPTION_KEY=URETTIGINIZ_64_KARAKTER_HEX_ANAHTAR
```

Önce PostgreSQL yöneticinizle `ufeg_user` ve ona ait boş `ufeg_bot` veritabanını oluşturun. Bot `ufeg_kv` tablosunu kurar. Supabase Auth, PostgREST veya Supabase SQL dosyaları kullanılmaz. Sürücü mevcut `pg` bağımlılığıdır. Doğrudan bağlantı veya transaction süresince aynı bağlantıyı koruyan havuz gerekir.

## Çalıştırma

Komutları proje kök klasöründe çalıştırın. Node.js kurulumu, `npm ci`, `.env` kopyalama ve oda tokeni/owner ayarları için [ortak kurulum rehberini](../database/README.md) izleyin. `.env` içindeki `DATABASE_ENCRYPTION_KEY` değerini `npm run db:key` ile bir kez üretip saklayın.

```sh
npm run config:check
npm run db:setup
npm run db:check
npm run db:smoke
npm start
```

Seçim: `DATABASE_PROVIDER=postgres`. Bağlantı kodu: [`src/services/database/drivers/sql.js`](../src/services/database/drivers/sql.js).

Sağlayıcı değiştirmek mevcut verileri otomatik taşımaz. Ortak hesap/Premium davranışı, yedekleme, testler ve taşıma sınırları [ana rehberde](../database/README.md) açıklanır.
