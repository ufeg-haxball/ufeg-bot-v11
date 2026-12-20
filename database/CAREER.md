# UFEG V11 bonservis ve kariyer

Oyuncu etkileşimleri yalnız mevcut HaxBall sohbeti, komut çıktıları, oyuncu kartları, duyurular ve bildirimler üzerinden gerçekleşir. Web sitesi veya HTTP API sunucusu yoktur.

## Güncel kapsam

Bonservis, rekor, piyasa sıralaması, form, trend, mevkiye göre OVR ve kariyer kartı korunur. Rozetler/başarımlar, haftalık ve aylık ödüller ile TOTW kaldırılmıştır. Eski rozetler sohbet adlarına eklenmez; yeni başarım veya dönem ödülü hesaplanmaz. Mevcut SP, XP, rank, maçın oyuncusu istatistiği ve oyun fiziği değişmez.

Komutlar: !bonservis [ad], !market / !topbonservis, !yukselenler, !dusenler, !rekor [ad], !karsilastir ad | ad, !form [ad], !kart [ad], !kariyer [ad]. Yanıtlar komutu kullanan oyuncuya özeldir.

Sohbet örneği: ⟦Lv.12 · €4.5M ↑⟧ Profesyonel • Deniz ❯ merhaba

## Hesaplar

Merkezi ayarlar: config/rules/player-career.config.js. Yeni hesap €100.000; alt sınır €50.000, üst sınır €1 milyar. Son 5 ve 20 uygun maçın notları, kariyer ortalaması, sınırlı rol katkısı ve istikrar kullanılır. Maçlık değişim en fazla +%8 / -%5; yüksek değerde büyüme yavaşlar. Premium/yönetici bonusu yoktur.

Bonservis uygunluğu: resmi match, ended sonucu, UID, geçerli takım/not ve en az 120 saniye canlı oyun. Little maç, ısınma, diziliş ve iptal kapsam dışıdır. Standart ana maç 900 saniyedir. Seri penaltılar mevcut sonuç akışıyla korunur.

OVR için en az 3 uygun maç ve 10 dakika gerekir. İlk 20 maç geçici gösterilir; yetenekler 0–99, eksik ölçüm null kalır. Form son 5 uygun maçtır; trend en az 3 kayıttan hesaplanır. Mevki görünümü mevcut 10 görünüm kuralını korur.

## Kalıcılık

JSON/SQLite/PostgreSQL/MySQL/MongoDB/Supabase ortak repository sözleşmesi korunur. Profil career alanı, accountIndex ve SHA256(uid:matchId) anahtarlı careerResults makbuzu aynı CAS işleminde yazılır. Kalıcı makbuz aynı maçın SP/XP/bonservisinin tekrar verilmesini engeller. Profil son 20 performansı, makbuzlar tam kompakt geçmişi saklar. listCareerHistory kayıt incelemesi ve tutarlılık testleri için korunur.

Eski achievements/activeBadge alanları profil okunurken kariyer görünümünden çıkarılır ve sonraki normal kariyer yazımında temizlenir. Eski careerPeriods belgeleri topluca silinmez; bot artık bunları okumaz veya yazmaz. Canlı veritabanında toplu silme yapılmadı.

SQL: supabase/setup/sql/career-v1.sql; UID/maç benzersizlik, tarih ve piyasa indeksleri, RLS koruması. Sunucu kontrollü yazımlar ve mevcut service_role/CAS entegrasyonu korunur. Maçın tüm oyuncuları tek global transaction değildir; outbox kısmen tamamlanmış sonucu tekrar dener. Bildirimler başarılı yazımdan sonra gönderilir; bağlantı kesilmesinde bildirim atlanabilir, kalıcı ödüller yinelenmez.

## Kurulum ve kontroller

Bu klasörde canlı bağlantı yok; migration/backfill canlıda uygulanmış sayılmaz. Mevcut db:setup yolu SQL kurulumunu içerir. career:backfill varsayılan yalnız kontrol; --apply değişiklik uygular. career:test odaklı testleri, career:simulate sentetik ekonomi simülasyonunu çalıştırır. Uzak veritabanı ve gerçek HaxBall istemcisi testleri ayrıca gerekir. Eski ZIP paylaşılacaksa npm run paketle ile yeniden oluşturulmalıdır.
