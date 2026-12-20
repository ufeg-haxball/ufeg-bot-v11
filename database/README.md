# Veritabanı kurulumu

Bot varsayılan olarak **yerel JSON dosyasına** kaydeder. Veritabanı hesabı, sunucusu veya bağlantı anahtarı gerekmez. İsteyen oda sahibi Supabase, PostgreSQL, MySQL, SQLite veya MongoDB kurup seçebilir. Tek seferde bir sağlayıcı kullanılır; seçimi `.env` içindeki `DATABASE_PROVIDER` belirler. Alan boşsa veya yazılmamışsa `json` kullanılır. Mevcut `SUPABASE_*` alanlarını doldurmak tek başına Supabase'i etkinleştirmez.

Kayıt/giriş, nick koruması, auth devri, Premium, dil ve yazı tipi, kariyer istatistikleri, sıralamalar, maç arşivi ve süreli banlar seçilen veritabanında saklanır. Oyuncuya yeni hesap kimliği ezberletilmez; Premium komutu odadaki oyuncu numarasıyla, terminal komutu auth ile çalışır. Sistemin ilişkileri korumak için kullandığı iç kayıt anahtarı kullanıcı komutu değildir.

Her sağlayıcının proje kökünde ayrı kurulum klasörü bulunur:

| Klasör | `.env` seçimi | Kurulum rehberi |
| --- | --- | --- |
| `json/` | `DATABASE_PROVIDER=json` (varsayılan) | [JSON](../json/README.md) |
| `supabase/` | `DATABASE_PROVIDER=supabase` | [Supabase](../supabase/README.md) |
| `postgresql/` | `DATABASE_PROVIDER=postgres` | [PostgreSQL](../postgresql/README.md) |
| `mysql/` | `DATABASE_PROVIDER=mysql` | [MySQL](../mysql/README.md) |
| `sqlite/` | `DATABASE_PROVIDER=sqlite` | [SQLite](../sqlite/README.md) |
| `mongodb/` | `DATABASE_PROVIDER=mongodb` | [MongoDB](../mongodb/README.md) |

Bu klasörler sağlayıcıya özel kurulum belgelerini ve varsa kurulum dosyalarını içerir. Ortak veri erişim kodları `src/services/database/` içinde tutulur.

## Ortak başlangıç

1. Node.js **22.15 veya üzerini** kurun; `.nvmrc` dosyası Node 22 belirtir.
2. Proje klasöründe `npm ci` çalıştırın.
3. `.env.example` dosyasını `.env` adıyla kopyalayın. Windows PowerShell: `Copy-Item .env.example .env`. Linux/macOS: `cp .env.example .env`.
4. `HAXBALL_TOKEN`, `OWNER_AUTH` ve oda tercihlerini doldurun. JSON kullanacaksanız veritabanı alanlarını doldurmanız gerekmez; ardından `npm start` yeterlidir. Dosyalar ilk açılışta hazırlanır.
5. Başka sağlayıcı kullanacaksanız ilgili bölümü izleyin. PostgreSQL/MySQL/SQLite/MongoDB için `npm run db:key` çalıştırın; çıkan 64 karakterlik değeri `DATABASE_ENCRYPTION_KEY` alanına yapıştırın. Bu işlem veritabanına bağlanmaz. **Anahtarı saklayın; her açılışta yeniden üretmeyin.** JSON bunu otomatik yapar; Supabase kendi şifre sistemini kullanır.
6. İsteğe bağlı kontroller ve harici sağlayıcı kurulumu için:

```sh
npm run config:check
npm run db:setup
npm run db:check
npm run db:smoke
npm start
```

JSON'da `db:setup` zorunlu değildir; `db:check` ve bot başlangıcı da ilk kurulumu yapabilir. Diğer sağlayıcılarda `db:setup` tablo/koleksiyon ve sürüm kaydını oluşturur; mevcut kayıtları silmez. Aynı ayarlarla tekrar çalıştırılabilir. Harici sağlayıcılarda bot eksik şemayı kendiliğinden kurmaz. `db:smoke` JSON ve yeni sağlayıcılarda benzersiz bir geçici belgeyle okuma, yazma ve eşzamanlı güncelleme kontrolü yapıp belgeyi siler; hesap veya Premium oluşturmaz. Supabase için mevcut kapsamlı test betiği kullanılır.

JSON ve diğer yerel/bağımsız sağlayıcılarda `SUPABASE_*` bilgileri gerekli değildir. Harici SQL sunucusunu/veritabanını veya MongoDB kullanıcısını kendiniz hazırlayın. Kurulum kullanıcısına tablo/koleksiyon oluşturma izni gerekir. Sonraki çalışmalarda yalnız uygulama tablosu/koleksiyonu üzerinde okuma/yazma, PostgreSQL'de advisory lock, MongoDB'de transaction yetkileri yeterlidir.

## JSON — varsayılan, kurulum gerektirmez

[JSON kurulum rehberi](../json/README.md).

## SQLite

[SQLite kurulum rehberi](../sqlite/README.md).

## PostgreSQL

[PostgreSQL kurulum rehberi](../postgresql/README.md).

## MySQL

[MySQL kurulum rehberi](../mysql/README.md).

## MongoDB

[MongoDB kurulum rehberi](../mongodb/README.md).

## Supabase

Mevcut kurulum korunur:

```dotenv
DATABASE_PROVIDER=supabase
SUPABASE_URL=https://PROJENIZ.supabase.co
SUPABASE_SECRET_KEY=SUNUCU_ANAHTARINIZ
SUPABASE_DB_URL=postgresql://KULLANICI:PAROLA@SUNUCU:5432/postgres
```

Supabase'e özel ayrıntılar [mevcut kurulum rehberindedir](../supabase/README.md). Supabase seçildiğinde `DATABASE_ENCRYPTION_KEY` gerekmez; mevcut Supabase Auth ve SQL kuralları kullanılır. `db:setup:standalone`, `supabase:check`, credential onarım ve Supabase denetim betikleri yalnız Supabase içindir.

## Auth, şifre ve Premium davranışı

- Oyuncu ilk girişinde auth ile tanınır. Şifreyle korunan nick başka auth ile geldiğinde şifre gerekir.
- Başarılı şifre girişinde **yeni auth eski auth'un yerine geçer**. Premium ve kariyer bilgileri korunur; eski auth o hesaba otomatik giremez.
- JSON ve bağımsız dört veritabanında şifre doğrulaması rastgele salt ile `scrypt` üzerinden yapılır. Mevcut şifre hatırlatma özelliği için tutulan kopya AES-256-GCM ile şifrelenir; açık parola kaydedilmez. JSON'un otomatik `.key` dosyasını veya açıkça tanımladığınız `DATABASE_ENCRYPTION_KEY` değerini verilerle birlikte yedekleyin. Farklı anahtarla açılış reddedilir; anahtar değiştirme/migrasyon komutu bu sürümde yoktur.
- `!premiumver 7 30` / `!grantpremium 7 30`: yalnız `.env` içindeki `OWNER_AUTH` kullanabilir. Premium yoksa 30 gün verir; varsa **1: mevcut süreye ekle**, **2: bugünden itibaren yeni süre** seçimini bekler.
- Terminal: `npm run premium -- get AUTH`, `npm run premium -- grant AUTH 30`, `npm run premium -- revoke AUTH`. `grant` ekleme yapar. Oyuncunun önceden odaya girip hesap oluşturmuş olması gerekir. Terminalden değişiklik bir sonraki hesap girişinde uygulanır.

## Bağlantı ve işletim

`DATABASE_TIMEOUT_MS` varsayılan 10000, aralık 1000–60000 ms'dir. Bu süre bağlantı/sorgu/kilit beklemeleri içindir; uygulama kuyruğunda geçen toplam süreyi kapsayan bir SLA değildir. Bir odada bekleyen işler 256 ile sınırlandırılır. SQL/Mongo havuz üst sınırı 5'tir. İşlemler aynı kurulum içinde sırayla kilitlenir; birden fazla bot da aynı veritabanına bağlanabilir. Bu tutarlılık tercihi yüksek sayıda oda için throughput sınırı oluşturabilir; yükünüzle ölçün.

Yerel adreslerde TLS varsayılan kapalı, uzakta açıktır. `DATABASE_TLS=true` sertifika ve sunucu adı doğrulamasını zorunlu tutar; özel CA gerekiyorsa `DATABASE_CA_FILE` belirtin. MySQL bağlantı URL'sindeki seçenekler yerine bu açık ayarlar kullanılır. Parolalardaki `@ / # %` karakterlerini URL içinde percent-encode edin. Bağlantı/şema hataları loglara parola veya bağlantı URL'si basmaz.

Yeni kayıt formatı sürüm 1'dir. JSON dosyasında `records`, SQL'de `ufeg_kv`, MongoDB'de `ufeg_records` içinde kayıtlar bulunur; sağlayıcıya özel elle tablo düzenlemeye ihtiyaç yoktur. Tek kayıt üst sınırı 8 MiB'dir. Oyun döngüsü veritabanını beklemez; mevcut kayıt kuyrukları korunur. Yerel ban günlüğü ve maç sonuç/arşiv outbox dosyaları da korunur: **yedek ve paylaşımda `data/` kişisel veri sayılır**. `.env`, şifreleme anahtarı, JSON dosyaları, veritabanı dosyaları ve yedeklerini GitHub'a yüklemeyin.

Sağlayıcı seçimini değiştirmek verileri taşımaz. JSON ve bağımsız sağlayıcılar kendi dosya/veritabanlarını kullanır; **sağlayıcılar arasında kullanıcı/şifre/Premium/kariyer verilerinin otomatik migrasyonu dahil değildir**. Eski veritabanını veya JSON dosyasını silmeyin; taşıma ayrı bir doğrulama ve yedekleme işi gerektirir. Supabase kullanan mevcut kurulumlar `DATABASE_PROVIDER=supabase` değerini açıkça belirtmelidir.

## Doğrulama

`npm test` Supabase sözleşme testlerini, gerçek JSON/SQLite worker ve disk testlerini ve sürücü birim testlerini çalıştırır. JSON'da yeniden açılış, eşzamanlı güncelleme, işlem geri alma, bozuk dosya/anahtar, yazma hatası ve süreç zorla kapatıldıktan sonra kilidin bırakılması da kontrol edilir. PostgreSQL/MySQL/MongoDB canlı testleri bağlantı verilmedikçe atlanır; birim testleri canlı sunucu doğrulaması yerine geçmez.

| Sağlayıcı | Harici sunucu olmadan doğrulanan kapsam | Ek doğrulama |
| --- | --- | --- |
| JSON | Gerçek dosyada hesap, auth devri, şifre, Premium, tercihler, istatistik/sıralama, pozisyon, ban, arşiv, eşzamanlı güncelleme ve yeniden açılış | Kullanılacak diskte yedekten dönüş ve oda yükü |
| SQLite | Aynı uygulama sözleşmesi; gerçek SQLite dosyası, bağlantılar arası kilitleme ve yeniden açılış | Kullanılacak diskte yedekten dönüş ve oda yükü |
| Supabase | Hesap ve oyun verisi sözleşmeleri HTTP/SQL servis taklidiyle; bağlantı ayarlarının aynı kurulumda kalması | Gerçek Supabase projesinde SQL, Auth, izinler ve bağlantı |
| PostgreSQL | Ortak uygulama katmanı ve taklit bağlantıyla sürücü/transaction testleri | Gerçek PostgreSQL sunucusunda aşağıdaki sözleşme testi |
| MySQL | Ortak uygulama katmanı ve taklit bağlantıyla sürücü/transaction/TLS testleri | Gerçek MySQL sunucusunda aşağıdaki sözleşme testi |
| MongoDB | Ortak uygulama katmanı ve taklit oturumla transaction/replica set denetimleri | Gerçek replica set üzerinde aşağıdaki sözleşme testi |

`tests/integration/database-functionality.test.js`, JSON/SQLite ve Supabase servis taklidine aynı uygulama beklentilerini uygular. Mevcut Premium süresine ekleme veya bugünden itibaren sıfırlama, eski auth'un erişiminin kesilmesi, mükerrer maç kaydı, sıralama önbelleği, eski ban temizliği ve 100 kaydı aşan arşiv parçaları bu kapsamdadır. JSON/SQLite için `db:setup`, `db:check`, `db:smoke` ve terminal Premium komutları ayrı süreçlerde de denenir. Servis taklidi gerçek SQL kurulumu veya ağ bağlantısının çalıştığını kanıtlamaz.

İzole yerel test sunucuları için Docker kurulu bir makinede:

```sh
docker compose -f database/compose.test.yml up -d --wait
```

PowerShell'de test bağlantıları:

```powershell
$env:UFEG_DATABASE_TEST_WRITE='true'
$env:UFEG_TEST_POSTGRES_URL='postgresql://ufeg_test:test_only_password@127.0.0.1:55432/ufeg_test'
$env:UFEG_TEST_MYSQL_URL='mysql://ufeg_test:test_only_password@127.0.0.1:53306/ufeg_test'
$env:UFEG_TEST_MONGODB_URL='mongodb://127.0.0.1:27017/?replicaSet=rs0'
$env:UFEG_TEST_MONGODB_DATABASE='ufeg_test'
node --test tests/integration/native-database.test.js
```

Bu testler sentetik hesap ve maç kayıtları oluşturur. Yalnız adı `ufeg_test` ile başlayan, harcanabilir veritabanı kabul edilir. Gerçek `.env` bağlantısı kullanılmaz. Sonrasında `docker compose -f database/compose.test.yml down -v` yalnız bu Compose test verilerini siler. Bu Compose dosyası localhost'a bağlı, test parolalı bir test ortamıdır; üretim kurulumu değildir.

Yayına almadan önce kullanacağınız PostgreSQL/MySQL/MongoDB sunucusuyla canlı sözleşme testlerini ve `db:check`/`db:smoke` işlemlerini tamamlayın. Ağ kesilmesi, sertifika, yedekten dönüş ve çok oda yükü ayrıca kendi sunucu ortamında doğrulanmalıdır.
