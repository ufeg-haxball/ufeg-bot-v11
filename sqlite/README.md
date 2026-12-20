# SQLite

[Tüm sağlayıcılar ve ortak kurulum](../database/README.md)

```dotenv
DATABASE_PROVIDER=sqlite
SQLITE_FILE=data/database/ufeg.sqlite
DATABASE_ENCRYPTION_KEY=URETTIGINIZ_64_KARAKTER_HEX_ANAHTAR
```

Ek sunucu veya SQLite npm paketi gerekmez. Node'un yerleşik `node:sqlite` modülü kullanılır. Disk işlemleri ayrı worker'da çalışır; WAL ve tam senkron kayıt açıktır. Ana oyun iş parçacığı disk kilidi beklemez. [Node SQLite belgesi](https://nodejs.org/download/release/v22.13.0/docs/api/sqlite.html).

Veritabanını **yerel kalıcı diskte** tutun. OneDrive, ağ paylaşımı ve eşzamanlanan klasör yerine örneğin `C:/ufeg-data/ufeg.sqlite` seçebilirsiniz. Bu dosya proje dışında ise paylaşım paketine girmez. Yedek için botu güvenli kapatıp dosyayı kopyalayın; açık veritabanında yalnız ana dosyayı kopyalamak WAL kayıtlarını kaçırabilir. `:memory:` yalnız test içindir, kapatınca silinir.

## Çalıştırma

Komutları proje kök klasöründe çalıştırın. Node.js kurulumu, `npm ci`, `.env` kopyalama ve oda tokeni/owner ayarları için [ortak kurulum rehberini](../database/README.md) izleyin. `.env` içindeki `DATABASE_ENCRYPTION_KEY` değerini `npm run db:key` ile bir kez üretip saklayın.

```sh
npm run config:check
npm run db:setup
npm run db:check
npm run db:smoke
npm start
```

Seçim: `DATABASE_PROVIDER=sqlite`. Bağlantı kodu: [`src/services/database/drivers/sqlite.js`](../src/services/database/drivers/sqlite.js).

Sağlayıcı değiştirmek mevcut verileri otomatik taşımaz. Ortak hesap/Premium davranışı, yedekleme, testler ve taşıma sınırları [ana rehberde](../database/README.md) açıklanır.
