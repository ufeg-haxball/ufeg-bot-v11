# MySQL

[Tüm sağlayıcılar ve ortak kurulum](../database/README.md)

MySQL **8.0 veya üzeri**, InnoDB ve `utf8mb4` kullanılır; MySQL 8.4 test Compose dosyasına dahildir.

```dotenv
DATABASE_PROVIDER=mysql
DATABASE_URL=mysql://ufeg_user:PAROLA@127.0.0.1:3306/ufeg_bot
DATABASE_TLS=false
DATABASE_ENCRYPTION_KEY=URETTIGINIZ_64_KARAKTER_HEX_ANAHTAR
```

Önce MySQL yöneticinizle boş veritabanını ve bu veritabanına erişebilen kullanıcıyı oluşturun. `db:setup` `ufeg_kv` tablosunu InnoDB olarak açar. Transaction, satır kilidi ve parametreli sorgular için `mysql2` kullanılır. Kontrol/DDL komutları text protokolünden, uygulama değerleri prepared parametrelerle gönderilir. [mysql2 bağlantı havuzu belgesi](https://sidorares.github.io/node-mysql2/docs/examples/connections/create-pool), [MySQL prepared statement kapsamı](https://dev.mysql.com/doc/refman/8.0/en/sql-prepared-statements.html).

## Çalıştırma

Komutları proje kök klasöründe çalıştırın. Node.js kurulumu, `npm ci`, `.env` kopyalama ve oda tokeni/owner ayarları için [ortak kurulum rehberini](../database/README.md) izleyin. `.env` içindeki `DATABASE_ENCRYPTION_KEY` değerini `npm run db:key` ile bir kez üretip saklayın.

```sh
npm run config:check
npm run db:setup
npm run db:check
npm run db:smoke
npm start
```

Seçim: `DATABASE_PROVIDER=mysql`. Bağlantı kodu: [`src/services/database/drivers/sql.js`](../src/services/database/drivers/sql.js).

Sağlayıcı değiştirmek mevcut verileri otomatik taşımaz. Ortak hesap/Premium davranışı, yedekleme, testler ve taşıma sınırları [ana rehberde](../database/README.md) açıklanır.
