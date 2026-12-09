# MongoDB

[Tüm sağlayıcılar ve ortak kurulum](../database/README.md)

MongoDB **7.0 veya üzeri**, **replica set ya da sharded cluster** gerektirir. MongoDB Atlas kullanılabilir. Tek başına çalışan, replica set etkin olmayan `mongod` desteklenmez; bot bu durumda `mongodb_replica_set_required` hatasıyla durur.

```dotenv
DATABASE_PROVIDER=mongodb
DATABASE_URL=mongodb://ufeg_user:PAROLA@127.0.0.1:27017/?authSource=admin&replicaSet=rs0
MONGODB_DATABASE=ufeg_bot
DATABASE_TLS=false
DATABASE_ENCRYPTION_KEY=URETTIGINIZ_64_KARAKTER_HEX_ANAHTAR
```

Atlas örneğinde `mongodb+srv://...` adresini ve `DATABASE_TLS=true` kullanın; ağ erişimini ve veritabanı kullanıcısını Atlas'ta ayarlayın. Bot `ufeg_records` koleksiyonunu kurar. Auth taşıma, nick sahipliği ve Premium işlemleri transaction içinde yürür. Sürücünün transaction yeniden denemeleri içinde harici mesaj, ağ isteği veya şifre hesaplama yapılmaz. [MongoDB transaction belgesi](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/).

## Çalıştırma

Komutları proje kök klasöründe çalıştırın. Node.js kurulumu, `npm ci`, `.env` kopyalama ve oda tokeni/owner ayarları için [ortak kurulum rehberini](../database/README.md) izleyin. `.env` içindeki `DATABASE_ENCRYPTION_KEY` değerini `npm run db:key` ile bir kez üretip saklayın.

```sh
npm run config:check
npm run db:setup
npm run db:check
npm run db:smoke
npm start
```

Seçim: `DATABASE_PROVIDER=mongodb`. Bağlantı kodu: [`src/services/database/drivers/mongodb.js`](../src/services/database/drivers/mongodb.js).

Sağlayıcı değiştirmek mevcut verileri otomatik taşımaz. Ortak hesap/Premium davranışı, yedekleme, testler ve taşıma sınırları [ana rehberde](../database/README.md) açıklanır.
