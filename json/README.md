# JSON — varsayılan, kurulum gerektirmez

[Tüm sağlayıcılar ve ortak kurulum](../database/README.md)

```dotenv
DATABASE_PROVIDER=json
JSON_FILE=data/database/ufeg.json
DATABASE_ENCRYPTION_KEY=
```

İlk açılışta şu dosyalar hazırlanır:

| Dosya | Görevi |
| --- | --- |
| `data/database/ufeg.json` | Hesaplar, Premium, kariyer, ban ve maç arşivi kayıtları |
| `data/database/ufeg.json.key` | Şifre hatırlatma kopyalarını koruyan otomatik anahtar |
| `data/database/ufeg.json.bak` | Son yazmadan önceki sağlam JSON kopyası |

JSON okuma/yazma ve serileştirme ayrı worker'da yapılır. İşlemler sırayla uygulanır; başarısız işlem geri alınır. Değişiklikler önce aynı klasörde geçici dosyaya yazılıp diske gönderilir, ardından ana dosyanın yerine atomik olarak geçirilir. Sadece okuma yapılınca dosya tekrar yazılmaz. Şifreler doğrulama için hash, hatırlatma için şifreli kopya olarak tutulur; açık parola kaydedilmez. Bu, tüm JSON verisinin şifrelenmesi demek değildir: `data/` klasörü ve anahtar dosyası özel veridir.

**Bir JSON dosyasını aynı anda yalnız bir bot açabilir.** İkinci bot `database_in_use` hatası alır; böylece kayıtlar birbirini ezmez. Birden fazla oda için her odaya ayrı `JSON_FILE` verin veya ortak veritabanı sağlayıcısı seçin. Kilit Windows'ta named pipe, Linux'ta abstract Unix socket ile tutulur; normal ya da beklenmeyen süreç kapanışında işletim sistemi kilidi bırakır. TCP portu açılmaz. Diğer Unix sistemlerinde bir çöküşten kalan geçici socket'in, hiçbir bot çalışmıyorken elle kaldırılması gerekebilir. [Node IPC belgesi](https://nodejs.org/api/net.html#ipc-support).

Yerel kalıcı disk kullanın; OneDrive/ağ diski üzerinden aynı dosyayı birden fazla makinede açmayın. Büyük maç arşivleri büyüdükçe her yazmanın JSON dosyasını yeniden oluşturduğunu dikkate alın; büyük ve ortak kurulumlarda diğer sağlayıcılardan birini seçin.

Yedek alırken botu güvenli kapatıp JSON, `.key` ve `.bak` dosyalarını birlikte saklayın. Anahtar silinirse yeni anahtar üretilip mevcut hesaplar bozulmaz; açılış `database_key_missing` ile durur. `DATABASE_ENCRYPTION_KEY` ile anahtarın aslını sağlayabilirsiniz. Bozuk JSON'da `database_file_corrupt`, ana dosya kayıp ama yedeği varsa `database_file_missing` hatası alınır; mevcut dosyaların üzerine boş veri yazılmaz. Kurtarma için botu kapatın, mevcut dosyaları ayrıca saklayın ve sağlam yedeği ana dosya adına kopyalayın. `.bak` son değişikliği içermeyebilir. Disk yazma hatasında kayıt akışı durdurulur; disk/izin sorunu giderilip bot yeniden açılmalıdır.

## Çalıştırma

Komutları proje kök klasöründe çalıştırın. Node.js kurulumu, `npm ci`, `.env` kopyalama ve oda tokeni/owner ayarları için [ortak kurulum rehberini](../database/README.md) izleyin. JSON için `db:setup` veya elle anahtar üretmek gerekmez.

```sh
npm run config:check
npm start
```

Seçim: `DATABASE_PROVIDER=json`. Bağlantı kodu: [`src/services/database/drivers/json.js`](../src/services/database/drivers/json.js).

Sağlayıcı değiştirmek mevcut verileri otomatik taşımaz. Ortak hesap/Premium davranışı, yedekleme, testler ve taşıma sınırları [ana rehberde](../database/README.md) açıklanır.
