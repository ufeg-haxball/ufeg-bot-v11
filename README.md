# UFEG V11 Real Soccer Bot

HaxBall headless room built with Node.js and `node-haxball`. V11 combines a room-managed match flow, custom football rules, in-game player commands, persistent accounts and statistics. The default database is a local JSON file; other supported providers are optional.

<p align="center">
  <img src="kadoc.gif" width="48%" alt="UFEG BOT Gameplay 1">
  <img src="kadoc_2.gif" width="48%" alt="UFEG BOT Gameplay 2">
  <img src="formation.PNG" width="100%" alt="UFEG BOT Formation">
</p>

## Contents

- [English](#english)
- [Türkçe](#türkçe)

<a id="english"></a>

## English

**Contents:** [Features](#features) · [Requirements](#requirements) · [Quick start](#quick-start) · [Match flow](#match-flow) · [Formation and Season Best 11](#formation-and-season-best-11) · [In-game commands](#in-game-commands) · [Career and market value](#career-and-market-value) · [Room capacity and roles](#room-capacity-and-roles) · [Database providers](#database-providers) · [Configuration](#configuration) · [Scripts](#scripts) · [Troubleshooting and safe sharing](#troubleshooting-and-safe-sharing)

### Features

- **Match flow:** warm-up, little match, formation draft, full match and penalty shootout.
- **V11 formation:** 4-2-3-1 positions, red/blue formation maps and `!change` / `!değiş` position selection.
- **Season Best 11:** eligible players are selected from stored season match records and displayed in the formation map. It uses role and slot performance; it does not add eleven real room players.
- **Football actions:** referee decisions, offside, fouls, free kicks and walls, corners, goal kicks, throw-ins, in-match penalties, substitutions and slides, where enabled by the active match rules.
- **Player profile:** rank/level card, match statistics, ratings, market value, recent form, trend and position-based OVR card through in-game chat commands.
- **Persistent accounts:** auth-based identity, protected names, account statistics, bans, Premium status and match records using the selected database provider.
- **Optional Discord integration:** match/replay, chat, ban-report and top-stat channels can be configured separately. It is disabled by default.
- Turkish and English room messages and commands.

### Requirements

- Node.js 22.15.0 or later and npm.
- A HaxBall headless room token and the owner's HaxBall auth value.
- A database server only if you choose a remote database provider. JSON works locally without an external account.

### Quick start

1. Install dependencies with `npm ci` in the project folder.
2. Copy `.env.example` to `.env`.
3. Set `HAXBALL_TOKEN` and `OWNER_AUTH` in `.env`.
4. Keep `DATABASE_PROVIDER=json` for the default local store, or configure another provider using its guide below.
5. Run `npm start`.

Get a fresh headless token from [haxball.com/headlesstoken](https://www.haxball.com/headlesstoken) shortly before starting the room. Get the owner's public auth value from [haxball.com/playerauth](https://www.haxball.com/playerauth). Never publish `.env`, tokens, auth values, database URLs or database keys.

### Match flow

The normal automatic thresholds are based on eligible, non-AFK players:

| Eligible players | Phase |
|---:|---|
| 0–3 | Warm-up |
| 4–13 | Little match, played to 5 goals |
| 14 or more | Formation, then the full match |

During formation, captains and players complete the draft and position selection. If a full-match roster falls below the minimum needed to continue, the room can return to a smaller mode. A full match uses the configured duration, which defaults to **15 minutes** and can be changed with `MATCH_DURATION_MINUTES` (1–90).

If a tied match requires a shootout, the configured shootout flow starts with five attempts per team. If the score remains level after those attempts, teams continue one attempt at a time until the tie is broken. Shootout actions are separate from regular-time goals and match statistics as defined by the match result code.

### Formation and Season Best 11

The formation map uses the V11 4-2-3-1 layout. During position selection, use `!değiş` (English alias: `!change`) to release a selected position when the selection is open, then choose another available position. Use `!mevkim` / `!position` to see your selected position. Position changes are controlled by the formation system; they are not an unrestricted in-match teleport command.

The Season Best 11 display is calculated from the configured season's recorded match data. A player must meet the minimum appearance and position-time requirements. Slot scoring considers the player's rating and role-relevant actions; each player can fill at most one slot. Missing eligible candidates leave a slot empty. The selection is a formation-map display and does not count as a human player or consume an ordinary room slot.

### In-game commands

Commands are entered in the HaxBall room chat. `!yardım` / `!help` shows the active command categories and language-specific usage. Common commands include:

| Command | Purpose |
|---|---|
| `!tr`, `!en` | Change the room message language. |
| `!rank [player id]` / `!rütbe [oyuncu id]` | Show a rank and level card. |
| `!bonservis [name]` | Show a player's market value, change and ranking. |
| `!market` / `!topbonservis` | Show the market-value leaderboard. |
| `!yukselenler`, `!dusenler` | Show recent market-value risers or fallers. |
| `!form [name]` | Show recent eligible match form. |
| `!kart [name]` | Show position-based OVR and available attributes. |
| `!kariyer [name]` | Show the career view and rank card. |
| `!karsilastir name 1 \| name 2` | Compare two players; the `|` form supports names containing spaces. |
| `!mevkim` / `!position` | Show your selected position. |
| `!değiş` / `!change` | Release a formation position during the open selection stage. |
| `!dk` / `!time` | Show the configured full-match duration. |
| `!afk` | Toggle your AFK status. |
| `!seri` / `!streak` | Show the current team streak when available. |

Other commands cover registration and password protection, leaderboards, team chat, kits, moderation, bans, room management and Premium. Their exact aliases and permissions are shown by `!yardım`; do not assume every command is available to every role. Owner-only Premium grants use `!premiumver [id] [days]` (`!grantpremium` in English).

### Career and market value

Market value (`!bonservis`) depends on match eligibility, participation time, rating/form and position performance. Form (`!form`) is based on the most recent eligible matches, trend (`!yukselenler`, `!dusenler`) on recent value changes, and the position-based OVR card (`!kart`) on match statistics. If there is not enough history, some fields can be empty or not calculated.

### Room capacity and roles

The configured room list capacity is **30**. There are **no Premium-reserved places**. Up to **3 additional places** are reserved for administrators, for a maximum of 33 connections when all three are used. The public room capacity remains 30. Defaults are `ROOM_MAX_PLAYERS=30`, `VIP_RESERVED_SLOTS=0` and `ADMIN_RESERVED_SLOTS=3`.

The owner and configured management, senior-admin and admin auth lists have distinct permissions. Temporary in-room admin status does not grant owner-only commands. Keep auth values private. Premium is an account entitlement and is managed separately from room capacity.

### Database providers

Set one provider using `DATABASE_PROVIDER`:

| Provider | Value | Notes |
|---|---|---|
| JSON | `json` | Default; stores data locally and needs no database account. |
| Supabase | `supabase` | Requires the Supabase URL, server secret and database connection settings. |
| PostgreSQL | `postgres` | Requires `DATABASE_URL` and an encryption key. |
| MySQL | `mysql` | Requires `DATABASE_URL` and an encryption key. |
| SQLite | `sqlite` | Local database file and an encryption key. |
| MongoDB | `mongodb` | Requires `DATABASE_URL`, database name and an encryption key. |

Read the provider instructions in [`database/README.md`](database/README.md) and the corresponding `json/`, `supabase/`, `postgresql/`, `mysql/`, `sqlite/` or `mongodb/` folder. Changing providers does not automatically copy existing data. Back up the data and encryption key together. Use the database setup and check scripts documented below before switching a live room.

The career system stores match-derived records in the configured database. For Supabase, follow its current setup guide and apply any required career schema migration before relying on those records. Do not expose a Supabase secret or service-role key to players.

### Configuration

All supported environment variables and defaults are listed in [`.env.example`](.env.example). Common settings:

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_PROVIDER` | Selects the data provider. | `json` |
| `ROOM_NAME`, `ROOM_PASSWORD`, `ROOM_PUBLIC` | Room name, optional password and public listing. | `UFEG`, empty, `false` |
| `ROOM_MAX_PLAYERS` | Public/list capacity. | `30` |
| `VIP_RESERVED_SLOTS` | Premium-reserved places. | `0` |
| `ADMIN_RESERVED_SLOTS` | Extra places for admins. | `3` |
| `MATCH_DURATION_MINUTES` | Full-match duration. | `15` |
| `REPLAY_ENABLED` | Enables local match replay recording. | `true` |
| `DISCORD_ENABLED` | Enables configured Discord bot features. | `false` |
| `PERFORMANCE_MONITOR_ENABLED` | Enables performance log sampling. | `false` |
| `SYNC_DIAGNOSTICS_ENABLED` | Enables detailed synchronization diagnostics. | `true` |

Restart the bot after changing `.env`. Provider-specific variables and required keys are described in `.env.example` and the provider guide. Discord bot integration is optional and distinct from the public Discord invite URL.

### Scripts

These commands are defined in `package.json`:

| Command | Purpose |
|---|---|
| `npm start` | Start the room. |
| `npm run config:check` | Validate configuration. |
| `npm run db:key` | Generate an encryption key for supported non-JSON providers. |
| `npm run db:setup` | Prepare the selected provider's schema/storage. |
| `npm run db:check` | Check the selected provider. |
| `npm run db:smoke` | Run a temporary read/write check for the selected provider. |
| `npm run db:setup:standalone` | Run the standalone Supabase setup. |
| `npm run supabase:check` | Run Supabase-specific checks. |
| `npm run premium -- grant AUTH DAYS` | Grant Premium by auth from the terminal. |
| `npm run premium -- get AUTH` | Inspect Premium status by auth. |
| `npm run premium -- revoke AUTH` | Revoke Premium by auth. |
| `npm run career:backfill` | Preview career backfill. Review its help and output, and back up your data, before applying anything to a live room. |
| `npm run career:test` | Run focused career checks. |
| `npm run career:simulate` | Simulate career value behavior with synthetic profiles. |
| `npm run paketle` | Build the clean distribution archive. |
| `npm test` | Run the repository test runner. |
| `npm run perf:bench`, `npm run perf:soak` | Run performance benchmark or soak checks. |

### Troubleshooting and safe sharing

- **Room does not start:** verify that the headless token is fresh and `HAXBALL_TOKEN` and `OWNER_AUTH` are present in the root `.env`.
- **Configuration error:** run `npm run config:check` and compare the variable names with `.env.example`.
- **Database connection error:** verify `DATABASE_PROVIDER` and only that provider's required settings; then follow its setup guide and run `npm run db:check`.
- **A change has no effect:** restart the room after editing `.env`.
- **A player cannot join at capacity:** the public capacity is 30; the three extra places are reserved for admins.
- **A career profile has limited data:** market value, form and OVR need eligible match data; do not infer missing historical statistics.

For sharing, use `npm run paketle` and review the generated archive. Never distribute `.env`, database files, encryption keys, private auth data or production logs. A clean package does not include the live database; it will create local data when configured and started.

<a id="türkçe"></a>

## Türkçe

**İçindekiler:** [Özellikler](#özellikler) · [Gereksinimler](#gereksinimler) · [Hızlı başlangıç](#hızlı-başlangıç) · [Maç akışı](#maç-akışı) · [Diziliş ve Sezonun En İyi 11'i](#sezonun-en-iyi-11) · [Oyun içi komutlar](#oyun-içi-komutlar) · [Kariyer ve bonservis](#kariyer-ve-bonservis) · [Oda kapasitesi ve yetkiler](#oda-kapasitesi-ve-yetkiler) · [Veritabanı sağlayıcıları](#veritabanı-sağlayıcıları) · [Yapılandırma](#yapılandırma) · [Komut satırı scriptleri](#komut-satırı-scriptleri) · [Sorun giderme ve güvenli paylaşım](#sorun-giderme-ve-güvenli-paylaşım)

### Özellikler

- **Maç akışı:** ısınma, little maç, diziliş seçimi, ana maç ve seri penaltılar.
- **V11 dizilişi:** 4-2-3-1 mevkileri, red/blue diziliş haritaları ve `!değiş` / `!change` mevki seçimi.
- **Sezonun En İyi 11'i:** kayıtlı sezon maçlarından uygun oyuncuları seçip diziliş haritasında gösterir. Mevki ve rol performansını kullanır; odaya 11 gerçek oyuncu eklemez.
- **Futbol aksiyonları:** hakem kararları, ofsayt, faul, serbest vuruş ve baraj, korner, kale vuruşu, taç, maç içi penaltı, oyuncu değişimi ve kayma; etkin maç kurallarının izin verdiği şekilde.
- **Oyuncu profili:** oyun içi komutlarla rank/seviye kartı, maç istatistikleri, notlar, bonservis, form, trend ve mevkiye göre OVR kartı.
- **Kalıcı hesaplar:** seçilen veritabanı sağlayıcısında auth tabanlı kimlik, korumalı nick, hesap istatistikleri, banlar, Premium bilgisi ve maç kayıtları.
- **İsteğe bağlı Discord bağlantısı:** maç/replay, sohbet, ban raporu ve istatistik kanalları ayrı ayarlanabilir. Varsayılan olarak kapalıdır.
- Türkçe ve İngilizce oda mesajları ve komutlar.

### Gereksinimler

- Node.js 22.15.0 veya üzeri ve npm.
- HaxBall headless oda tokeni ve oda sahibinin HaxBall auth değeri.
- Yalnız uzak veritabanı sağlayıcısı seçilirse bir veritabanı sunucusu. Varsayılan JSON yerel çalışır.

### Hızlı başlangıç

1. Proje klasöründe `npm ci` ile bağımlılıkları kurun.
2. `.env.example` dosyasını `.env` olarak kopyalayın.
3. `.env` içindeki `HAXBALL_TOKEN` ve `OWNER_AUTH` alanlarını doldurun.
4. Yerel varsayılan için `DATABASE_PROVIDER=json` bırakın veya seçtiğiniz sağlayıcıyı kendi rehberine göre ayarlayın.
5. `npm start` ile odayı başlatın.

Başlatmadan kısa süre önce [haxball.com/headlesstoken](https://www.haxball.com/headlesstoken) üzerinden yeni bir headless token alın. Oda sahibinin herkese açık auth değeri [haxball.com/playerauth](https://www.haxball.com/playerauth) üzerinden alınır. `.env`, token, auth, veritabanı adresi ve anahtarlarını paylaşmayın.

### Maç akışı

Otomatik eşikler AFK olmayan ve akış için uygun oyuncu sayısına göre işler:

| Uygun oyuncu | Aşama |
|---:|---|
| 0–3 | Isınma |
| 4–13 | 5 gole kadar little maç |
| 14 veya üzeri | Diziliş, ardından ana maç |

Dizilişte kaptan seçimi/takım oluşturma ve mevki seçimi yapılır. Ana maç kadrosu devam etmek için gereken sayının altına düşerse oda daha küçük oyun moduna dönebilir. Ana maçın varsayılan süresi **15 dakikadır**; `MATCH_DURATION_MINUTES` ile 1–90 dakika arasında değiştirilebilir.

Eşit biten ve seri penaltı gerektiren maçta her takım önce beşer vuruş yapar. Eşitlik bozulmazsa kazanan belirlenene kadar takımlar sırayla birer vuruş yapar. Seri penaltı vuruşları, maç sonucu kodunun belirlediği şekilde normal süre gollerinden ve istatistiklerinden ayrı tutulur.

<a id="sezonun-en-iyi-11"></a>

### Diziliş ve Sezonun En İyi 11'i

Diziliş haritası V11 4-2-3-1 yerleşimini kullanır. Mevki seçimi açıkken seçtiğiniz yeri bırakmak için `!değiş` (İngilizce takma adı: `!change`) yazıp boş bir mevki seçebilirsiniz. `!mevkim` / `!position` seçili mevkiyi gösterir. Mevki değiştirme yalnız diziliş sistemi üzerinden yapılır; maç içinde istenen yere ışınlanma komutu değildir.

Sezonun En İyi 11'i, ayarlı sezonun kaydedilmiş maç verilerinden hesaplanır. Oyuncunun maç ve ilgili mevkide oynama süresi eşiklerini karşılaması gerekir. Mevki puanı nota ve o rolün istatistiklerine göre hesaplanır; bir oyuncu en fazla tek mevkiyi doldurabilir. Uygun aday yoksa mevki boş kalır. Bu, diziliş haritasında bir gösterimdir; gerçek oyuncu sayısına veya normal oda kapasitesine eklenmez.

### Oyun içi komutlar

Komutlar HaxBall oda sohbetine yazılır. `!yardım` / `!help` etkin komut kategorilerini ve dile göre kullanım biçimlerini gösterir. Sık kullanılan komutlar:

| Komut | İşlev |
|---|---|
| `!tr`, `!en` | Oda mesajlarının dilini değiştirir. |
| `!rank [oyuncu id]` / `!rütbe [oyuncu id]` | Rank ve seviye kartını gösterir. |
| `!bonservis [isim]` | Oyuncunun bonservisini, değişimini ve sıralamasını gösterir. |
| `!market` / `!topbonservis` | Bonservis sıralamasını gösterir. |
| `!yukselenler`, `!dusenler` | Son dönemde değeri yükselen veya düşen oyuncuları gösterir. |
| `!form [isim]` | Son uygun maçlardaki formu gösterir. |
| `!kart [isim]` | Mevkiye göre OVR ve mevcut yetenekleri gösterir. |
| `!kariyer [isim]` | Kariyer görünümünü ve rank kartını gösterir. |
| `!karsilastir isim 1 \| isim 2` | İki oyuncuyu karşılaştırır; `|` biçimi boşluklu isimleri destekler. |
| `!mevkim` / `!position` | Seçili mevkiyi gösterir. |
| `!değiş` / `!change` | Seçim açıkken diziliş mevkiini bırakır. |
| `!dk` / `!time` | Ana maç süresini gösterir. |
| `!afk` | AFK durumunu açar veya kapatır. |
| `!seri` / `!streak` | Varsa mevcut takım serisini gösterir. |

Diğer komutlar hesap/şifre koruması, sıralamalar, takım sohbeti, formalar, moderasyon, ban yönetimi, oda ayarları ve Premium içindir. Takma adlar ve yetkiler `!yardım` içinde gösterilir; her komut her role açık değildir. Premium verme komutu yalnız oda sahibine açıktır: `!premiumver [id] [gün]` (İngilizce: `!grantpremium`).

### Kariyer ve bonservis

Bonservis (`!bonservis`) maç uygunluğuna, katılım süresine, nota/forma ve mevki performansına bağlıdır. Form (`!form`) son uygun maçlara, trend (`!yukselenler`, `!dusenler`) yakın dönemdeki değer değişimlerine, mevkiye göre OVR kartı (`!kart`) ise maç istatistiklerine dayanır. Yeterli geçmiş yoksa bazı alanlar boş veya hesaplanmamış olabilir.

### Oda kapasitesi ve yetkiler

Oda listesindeki yapılandırılmış kapasite **30 kişidir**. Premium için ayrılmış yer yoktur. 30 kişiden sonra yalnız yöneticilere ayrılmış **3 ek yer** bulunur; üçü de kullanılırsa toplam bağlantı sayısı 33 olabilir. Herkese görünen kapasite 30 kalır. Varsayılanlar: `ROOM_MAX_PLAYERS=30`, `VIP_RESERVED_SLOTS=0`, `ADMIN_RESERVED_SLOTS=3`.

Oda sahibi, Yönetim, Üst Yetkili ve Yetkili auth listeleri farklı izinlere sahiptir. Oyun içinde geçici admin yapılmak, oda sahibine özel komutları açmaz. Auth bilgilerini gizli tutun. Premium hesap yetkisidir ve oda kapasitesinden ayrıdır.

### Veritabanı sağlayıcıları

`DATABASE_PROVIDER` ile tek sağlayıcı seçilir:

| Sağlayıcı | Değer | Açıklama |
|---|---|---|
| JSON | `json` | Varsayılan; yerel kayıt, harici veritabanı hesabı gerekmez. |
| Supabase | `supabase` | Supabase URL'si, sunucu gizli anahtarı ve veritabanı bağlantısı gerekir. |
| PostgreSQL | `postgres` | `DATABASE_URL` ve şifreleme anahtarı gerekir. |
| MySQL | `mysql` | `DATABASE_URL` ve şifreleme anahtarı gerekir. |
| SQLite | `sqlite` | Yerel veritabanı dosyası ve şifreleme anahtarı gerekir. |
| MongoDB | `mongodb` | `DATABASE_URL`, veritabanı adı ve şifreleme anahtarı gerekir. |

[`database/README.md`](database/README.md) ve ilgili `json/`, `supabase/`, `postgresql/`, `mysql/`, `sqlite/` veya `mongodb/` klasörünün rehberini izleyin. Sağlayıcı değiştirmek mevcut veriyi otomatik taşımaz. Veritabanını ve şifreleme anahtarını birlikte yedekleyin. Canlı odayı değiştirmeden önce kurulum ve kontrol komutlarını kullanın.

Kariyer sistemi maçtan türetilen kayıtları seçili veritabanında saklar. Supabase için bu kayıtları kullanmadan önce güncel Supabase rehberini izleyin ve gereken kariyer şema migration'ını uygulayın. Supabase gizli/service-role anahtarını oyuncularla paylaşmayın.

### Yapılandırma

Desteklenen değişkenler ve varsayılanlar [`.env.example`](.env.example) içindedir. Sık kullanılanlar:

| Değişken | İşlev | Varsayılan |
|---|---|---|
| `DATABASE_PROVIDER` | Veritabanını seçer. | `json` |
| `ROOM_NAME`, `ROOM_PASSWORD`, `ROOM_PUBLIC` | Oda adı, isteğe bağlı şifre ve liste görünürlüğü. | `UFEG`, boş, `false` |
| `ROOM_MAX_PLAYERS` | Genel kapasite. | `30` |
| `VIP_RESERVED_SLOTS` | Premium'a ayrılan yer. | `0` |
| `ADMIN_RESERVED_SLOTS` | Yöneticilere ek yer. | `3` |
| `MATCH_DURATION_MINUTES` | Ana maç süresi. | `15` |
| `REPLAY_ENABLED` | Yerel maç replay kaydını açar. | `true` |
| `DISCORD_ENABLED` | Ayarlı Discord botu özelliklerini açar. | `false` |
| `PERFORMANCE_MONITOR_ENABLED` | Performans örnekleme loglarını açar. | `false` |
| `SYNC_DIAGNOSTICS_ENABLED` | Ayrıntılı senkronizasyon teşhisini açar. | `true` |

`.env` değişikliğinden sonra botu yeniden başlatın. Sağlayıcıya özel değişkenler ve anahtarlar `.env.example` ile sağlayıcı rehberinde açıklanır. Discord bot bağlantısı, herkese açık Discord davet bağlantısından ayrıdır ve isteğe bağlıdır.

### Komut satırı scriptleri

Bu komutlar `package.json` içinde tanımlıdır:

| Komut | İşlev |
|---|---|
| `npm start` | Odayı başlatır. |
| `npm run config:check` | Yapılandırmayı doğrular. |
| `npm run db:key` | JSON dışındaki uygun sağlayıcılar için şifreleme anahtarı üretir. |
| `npm run db:setup` | Seçili sağlayıcının şema/depolamasını hazırlar. |
| `npm run db:check` | Seçili sağlayıcıyı kontrol eder. |
| `npm run db:smoke` | Seçili sağlayıcıda geçici okuma/yazma kontrolü yapar. |
| `npm run db:setup:standalone` | Supabase'e özel standalone kurulumu çalıştırır. |
| `npm run supabase:check` | Supabase'e özel kontrolleri çalıştırır. |
| `npm run premium -- grant AUTH DAYS` | Terminalden auth ile Premium verir. |
| `npm run premium -- get AUTH` | Auth ile Premium durumuna bakar. |
| `npm run premium -- revoke AUTH` | Auth üzerinden Premium'u kaldırır. |
| `npm run career:backfill` | Kariyer backfill önizlemesini çalıştırır. Canlı odada bir şey uygulamadan önce yardım ve çıktıyı inceleyin, verilerinizi yedekleyin. |
| `npm run career:test` | Kariyer odaklı kontrolleri çalıştırır. |
| `npm run career:simulate` | Sentetik profillerle bonservis davranışını simüle eder. |
| `npm run paketle` | Temiz dağıtım arşivini oluşturur. |
| `npm test` | Repository test çalıştırıcısını başlatır. |
| `npm run perf:bench`, `npm run perf:soak` | Performans ölçümü veya uzun süreli dayanıklılık kontrolü yapar. |

### Sorun giderme ve güvenli paylaşım

- **Oda açılmıyor:** headless tokenin yeni olduğunu ve proje kökündeki `.env` içinde `HAXBALL_TOKEN` ile `OWNER_AUTH` bulunduğunu kontrol edin.
- **Yapılandırma hatası:** `npm run config:check` çalıştırıp değişken adlarını `.env.example` ile karşılaştırın.
- **Veritabanı bağlantısı başarısız:** `DATABASE_PROVIDER` ve yalnız seçtiğiniz sağlayıcının ayarlarını kontrol edin; sağlayıcı rehberini izleyip `npm run db:check` çalıştırın.
- **Değişiklik uygulanmadı:** `.env` düzenlemesinden sonra botu yeniden başlatın.
- **Oyuncu kapasitede giremiyor:** genel kapasite 30'dur; ek üç yer yöneticilere ayrılmıştır.
- **Kariyer profili eksik:** bonservis, form ve OVR uygun maç verisine bağlıdır; eksik geçmiş için istatistik varsaymayın.

Projeyi paylaşırken `npm run paketle` ile arşiv oluşturun ve içeriğini gözden geçirin. `.env`, veritabanı dosyası, şifreleme anahtarı, özel auth bilgisi veya üretim loglarını paylaşmayın. Temiz paket canlı veritabanını içermez; yapılandırılıp çalıştırıldığında yerel kayıt dosyaları oluşturabilir.

