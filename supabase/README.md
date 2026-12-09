# Bagimsiz futbol veritabani

Bu rehber isteğe bağlı `DATABASE_PROVIDER=supabase` kurulumu içindir. Varsayılan
JSON kaydı ve PostgreSQL, MySQL, SQLite, MongoDB seçenekleri için
[veritabanı kurulum rehberini](../database/README.md) kullanın.

Kurulum dosyaları `setup/` altında düzenlenmiştir:

```text
supabase/
  README.md
  setup/
    sql/       SQL kurulum ve güncelleme dosyaları
    certs/     Bağlantı sertifikası
```

Kurulum komutları bu dosyaları otomatik bulur.

Supabase secildiginde oda kendisine ait tek bir Supabase projesini kullanir. Hesaplar, nick korumasi,
sifreler, dil, Premium, futbol istatistikleri, XP, siralama ve banlar bu projeye aittir.
Baska odalarla baglanti veya esitleme yapilmaz. shared-* ve hb_* teknik isimleri
mevcut kod sozlesmesidir; baska bir projeye baglanti olusturmaz.

## Kurulum ve calistirma

Once `.env` icinde `DATABASE_PROVIDER=supabase` secin. Varsayilan JSON oldugu
icin yalniz baglanti bilgilerini doldurmak Supabase'i etkinlestirmez.

.env icindeki uc baglanti ayni Supabase projesine ait olmalidir:

- SUPABASE_URL: projenin HTTPS API adresi.
- SUPABASE_SECRET_KEY: sunucuya ozel secret anahtar (eski service-role JWT de desteklenir).
- SUPABASE_DB_URL: PostgreSQL veya session pooler baglantisi.

    npm install
    npm run db:setup
    npm run db:check
    npm start

Onceki projelerdeki komut dizisi de desteklenir:

    npm install
    npm run db:setup:standalone
    npm run db:check
    npm start

db:setup ve db:setup:standalone ayni kurulum dosyasini calistirir.
npm start yerine node index.js de kullanilabilir. Ilk kurulumdan once yukaridaki
uc .env degerini kendi Supabase projenize gore doldurun; SQL Editor'e elle SQL
yapistirmaniz gerekmez.

Windows PowerShell'de npm.cmd kullanilabilir. Her yeni alici kendi bos
Supabase projesinde kurulum yapar. Oda ayarlari proje kokundeki .env.example
dosyasinda bulunur. Yerel ayarlar icin
npm run config:check komutu kullanilabilir; bu kontrol ag istegi yapmaz.

db:setup bos hedefi dogrulayip tum SQL'i tek transaction icinde kurar. Baska bir
uygulamanin tablolari veya hesaplari varsa islem durur; veri silinmez. Bu botun
mevcut kurulumunu tanir ve yalniz auth kimligi guncellemesini uygular. Eski parola
fonksiyonlarini yeniden acmaz; hesap, sifre, istatistik ve Premium kayitlarini tasimaz
veya silmez.

Mevcut kurulumu yeni surume gecirirken botu durdurun ve ayni Supabase ayarlariyla:

    npm run db:setup
    npm run db:check
    npm start

Bu komutlar yeni kodu indirince kendiliginden calismaz. Guncelleme uygulanmamis
veritabaninda bot `auth_identity_upgrade_required` hatasiyla acilisi durdurur.
SQL Editor kullanan mevcut kurulumlar, yalniz [auth-identity.sql](./setup/sql/auth-identity.sql)
dosyasini bir transaction icinde calistirabilir. `standalone.sql` mevcut veritabani
icin kullanilmaz.

SQL Editor ile kurulum gerekiyorsa yeni, bos projede yalnizca
[standalone.sql](./setup/sql/standalone.sql) calistirilir. Bu dosya hesap, futbol belgeleri,
parola v2 kilitleri, Premium ve kurulum kimligi dahil tam pakettir. Kaynak dosyalarini
ayri ayri tekrar calistirmayin. Paketi yeniden uretmek icin:

    node scripts/build-standalone-sql.js

Bu uretim komutu veritabanina baglanmaz. Oda acilisinda API ve PostgreSQL'deki
kurulum kimlikleri karsilastirilir; farkli projelere ait ayarlar veya etkin
olmayan parola protokoluyle oda acilmaz. Acilis kontrolu salt okunurdur;
tablo olusturmaz veya veri degistirmez. Oynayan oyunculara periyodik dogrulama eklemez.

## Saklanan veriler

| Konum | Veri |
| --- | --- |
| auth.users | Supabase Auth hesabi ve parola dogrulamasi |
| hb_identity.profiles | Supabase'in dahili kullanici anahtari, dahili Auth e-postasi, dil, nick ve parola koruma durumu |
| hb_identity.auth_links | Guncel HaxBall auth ozeti, hesap bagi ve eski auth iptal bilgisi |
| hb_identity.nickname_claims | Korunan nick ve gecici koruma rezervasyonu |
| hb_identity.credential_copies | Mevcut sifre hatirlatma ozelliginin parola kopyasi |
| hb_identity.credential_protocol / credential_operations | Parola v2 protokolu ve eszamanli islem kilitleri |
| hb_identity.login_throttles | Auth/nick/conn basina giris islem limiti |
| hb_identity.premium_memberships | Bu odadaki Premium uyelik bitis zamani |
| hb_identity.football_installation | Bu veritabanina ait kurulum kimligi |
| public.room_documents: users/{uid}/profile | Futbol istatistikleri, XP, font, mevki, mac ve mevki islem kayitlari |
| room_documents: accountIndex/{uid} | Siralama icin hesap ozeti |
| room_documents: activeBans/{authHash} | Sureli banlar |
| room_documents: playerIdentities/... | Onceki isim bilgileri |
| room_documents: matchArchives/..., matchArchiveIndex/..., playerMatchArchives/... | Istege bagli mac arsivleri |

Futbol belgeleri SUPABASE_DB_URL ve en fazla 5 baglantili pg havuzuyla okunup
yazilir. Hesaplar Supabase Auth Admin ve hb_* HTTP RPC'lerini kullanir. Her iki
yol da ayni bagimsiz projeye gider.

RLS kapalidir. anon ve authenticated rollerinin uygulama tablolarina ve sunucu
fonksiyonlarina erisimi SQL yetkileriyle kapali tutulur. TLS sertifikasi ve sunucu
adi dogrulanir. Varsayilan resmi CA: supabase/setup/certs/prod-ca-2021.crt; baska resmi
CA dosyasi icin SUPABASE_DB_CA_FILE tanimlanabilir. TLS dogrulamasi kapatilmaz.

## Kontroller

    npm run db:check
    npm run db:check -- --write-test
    npm run db:smoke
    node scripts/audit-database-readonly.js

- db:check: baglanti, kurulum eslesmesi, parola protokolu, Auth Admin, Premium ve
  futbol RPC erisimi. Oyuncu olusturmaz.
- --write-test: rastgele bir systemChecks/ belgesinde yazma, CAS ve eszamanli
  guncelleme kontrolu yapar; kendi test belgesini siler.
- db:smoke: yalniz bu projede gecici hesaplarla gercek kayit/giris, nick koruma,
  auth devri, parola, dil/font, Premium, mac odulleri, istatistik, mevki, ban ve arsiv
  islemlerini sinar. Olusturdugu hesaplari, belgeleri ve limit kayitlarini temizler.
  Temizlik yarim kalirsa logs/standalone-live-cleanup.json inceleme icin tutulur.
- Salt okunur audit yalniz toplu tutarlilik sonuclari basar; hesap veya sifre basmaz.

## Oyuncu kimligi ve auth degisimi

Oyuncu ve yonetici islemlerinde kimlik HaxBall auth degeridir. `!auth` (alternatifi
`!kimlik`) oyuncuya yalniz kendi auth degerini ozel anonsla gosterir. `!hesap`,
`!account` ve `!hesapid` kaldirilmistir; oyuncuya ayri bir hesap ID'si gosterilmez.

Ilk giriste auth ile otomatik hesap acilir. Oyuncu `!kayit SIFRE` / `!register PASSWORD`
ile nickini korur. Ayni auth tekrar geldiginde otomatik giris yapar. Farkli auth
ile kayitli nickini kullanan oyuncu `!giris SIFRE` / `!login PASSWORD` ile girer.
Dogru sifre dogrulandiktan sonra yeni auth eski auth'un yerine gecer. Hesaba ayni
anda tek auth baglidir. Yanlis sifre auth bagini degistirmez. Eski auth kayitli
nicke otomatik giris yapamaz ve o hesabin Premium uyeligine erisemez. Tekrar dogru
sifreyle giris yaparsa o auth bu kez guncel auth olur.

Premium, XP, istatistikler, dil/font, mevki ve hesapla iliskili banlar ayni hesapta
kalir. Auth degisimi banlari silmez. Odada ayni nickin ayni anda kullanilmasini
engelleyen kural korunur; bu durumda once eski baglanti kapatilmalidir.

Supabase Auth, `auth.users.id` alanini UUID olarak zorunlu tutar. Mevcut sifreleri
ve hesap iliskilerini bozmamak icin bu anahtar yalniz veritabani/ic kod iliskisi
olarak korunur. Oyuncu veya yonetici UID bulmaz ve UID ile islem yapmaz. Gercek
auth, istekten once SHA-256 ile ozetlenir; auth_links bu ozeti saklar. Gelecekteki
veritabani uyarlamalari da disaridan auth alip kendi dahili anahtarina cevirir.

## Premium verme ve okuma

Oda sahibi, odanin sohbetinde `!premiumver 7 30` yazarak oda ID'si 7 olan oyuncuya
30 gun Premium verebilir. Ingilizce karsiligi `!grantpremium 7 30` seklindedir. Gun sayisi
1-3650 arasinda olmalidir. Bot once veritabanindaki guncel Premium durumunu okur.
Aktif Premium yoksa sure dogrudan verilir. Aktif Premium varsa yalniz owner'a kalan sure
ve iki secenek gosterilir; owner 60 saniye icinde sohbetten `1` veya `2` yazar:

1. Mevcut Premium bitis tarihine belirtilen gun sayisi eklenir.
2. Eski kalan sure kullanilmaz; bugunden itibaren belirtilen gun sayisi yeni
   Premium suresi olur. Ornegin yanlis verilen 300 gun bu sekilde 30 gune ayarlanir.

Secim yaniti genel sohbete/Discord'a gitmez ve kaptan/yardim secimi sayilmaz.
Hedef oyuncu veya hesabi degisirse ya da secim suresi dolarsa islem uygulanmaz.
Yeni bir !premiumver komutu onceki bekleyen secenegin yerine gecer.
Hedef oyuncu hesabina giris yapmis olmalidir. Bot auth degerini kendisi bulur.
Yetki yalniz `.env` icindeki `OWNER_AUTH` ile birebir eslesen oyuncudadir;
`ADMIN_AUTHS` listesinde bulunmak veya oda admini olmak bu yetkiyi vermez.
Veritabanina basariyla kaydedildikten sonra hedefin acik oturumunda Premium hemen
etkinlesir. Islem sonucu yalniz oda sahibine gonderilir.

Oyuncu `!auth` ile guncel HaxBall auth degerini ogrenir. Terminalde AUTH yerine
bu degeri yazin (nick, oda icindeki sayisal ID veya Supabase UUID'si degil):

    npm run premium -- get AUTH
    npm run premium -- grant AUTH 30
    npm run premium -- revoke AUTH

grant mevcut Premium bitisi gelecekteyse oradan, degilse simdiden itibaren gun ekler
(1-3650). Terminalden yapilan degisiklik sonraki dogrulanmis hesap girisinde uygulanir; mevcut
oturumun Premium bilgisi sabittir. Oyuncunun bilgi komutu !premium'tir.
Auth degistiginde Premium korunur; sonraki yonetim islemleri yeni auth ile yapilir.
Henuz odaya hic girmemis veya iptal edilmis auth'a Premium verilemez/kaldirilamaz.
