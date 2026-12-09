// Maintains both supported languages and their placeholder contract.
const fs=require('node:fs');
const messages={
 title:['━━━━━━━━ {title} ━━━━━━━━','━━━━━━━━ {title} ━━━━━━━━'],
 identity:['👤 {name} • {position} • {rank}','👤 {name} • {position} • {rank}'],
 value:['💶 Güncel piyasa değeri: {value}','💶 Market value: {value}'],
 peak:['🏆 Kariyer rekoru: {value}','🏆 Career peak: {value}'],
 change:['📈 Son maç değişimi: {value} (%{percent})','📈 Last match change: {value} ({percent}%)'],
 change5:['📊 Son 5 maç değişimi: {value}','📊 Last 5 matches: {value}'],
 ranking:['🌐 Piyasa sıralaması: {rank} / {total}','🌐 Market ranking: {rank} / {total}'],
 trend:['📈 Trend: {value}','📈 Trend: {value}'],
 sample:['Veri: {count}/{target} maç','Sample: {count}/{target} matches'],
 empty:['Yeterli veri yok.','Insufficient data.'],provisional:['Geçici','Provisional'],established:['Hesaplandı','Calculated'],
 ovr:['OVR: {value} • {status}','OVR: {value} • {status}'],attribute:['{name}: {value}','{name}: {value}'],
 level:['Seviye: {value}','Level: {value}'],average:['⭐ Kariyer ortalama notu: {value}','⭐ Career average rating: {value}'],
 'leaderboard.row':['{rank}. {name} • {value}','{rank}. {name} • {value}'],
 'compare.usage':['Kullanım: !karsilastir Deniz Efe veya !karsilastir Ad Soyad | Diğer Ad','Usage: !karsilastir Deniz Efe or !karsilastir Full Name | Other Name'],
 'compare.row':['{name} • {position} • OVR {ovr} • Not {rating} • {value}','{name} • {position} • OVR {ovr} • Rating {rating} • {value}'],
 career_not_found:['✖ Oyuncu bulunamadı.','✖ Player not found.'],
 career_ambiguous:['✖ Birden fazla oyuncu eşleşti; tam adını yaz.','✖ Multiple players matched; enter the full name.'],
 career_unavailable:['✖ Kariyer servisi kullanılamıyor.','✖ Career service unavailable.'],
 error:['✖ Kariyer bilgisi kaydedilemedi veya alınamadı. Tekrar dene.','✖ Could not read or save career data. Try again.'],
 'notice.change':['📈 Piyasa Değeri | {before} → {after} ({change})','📈 Market Value | {before} → {after} ({change})'],
 'notice.down':['📉 Piyasa Değeri | {before} → {after} ({change})','📉 Market Value | {before} → {after} ({change})'],
 'notice.same':['➖ Piyasa Değeri | {after} — Değişmedi','➖ Market Value | {after} — Unchanged'],
 'notice.record':['🏆 Yeni Rekor! Kariyerinin en yüksek piyasa değeri: {value}','🏆 New record! Career peak market value: {value}'],
 'form.results':['Son maçlar: {value}','Recent results: {value}'],
 'form.ratings':['Maç notları: {value}','Ratings: {value}'],
 'form.average':['⭐ Form ortalaması: {value}','⭐ Form average: {value}'],
 'form.status':['🔥 Form durumu: {value}','🔥 Form: {value}'],
};
for(const [key,tr,en] of [
 ['trend.up','Yükselişte','Rising'],['trend.down','Düşüşte','Falling'],['trend.stable','Stabil','Stable'],['trend.insufficient','Yetersiz veri','Insufficient data'],
 ['result.win','G','W'],['result.draw','B','D'],['result.loss','M','L'],
 ['form.extraordinary','Olağanüstü form','Exceptional'],['form.good','Formda','In form'],['form.stable','Stabil','Stable'],['form.poor','Formsuz','Out of form'],['form.declining','Düşüşte','Declining'],['form.insufficient','Yetersiz veri','Insufficient data'],
 ['attribute.shooting','ŞUT','SHOOTING'],['attribute.passing','PAS','PASSING'],['attribute.defending','DEFANS','DEFENDING'],['attribute.goalkeeping','KALECİLİK','GOALKEEPING'],['attribute.positioning','POZİSYON','POSITIONING'],['attribute.discipline','DİSİPLİN','DISCIPLINE'],['attribute.consistency','İSTİKRAR','CONSISTENCY'],
])messages[key]=[tr,en];
const titles={bonservis:'UFEG TRANSFERMARKET',rekor:'UFEG CAREER PEAK',kariyer:'UFEG CAREER',kart:'UFEG PLAYER CARD',form:'UFEG PLAYER FORM',market:'UFEG MARKET TOP 10',yukselenler:'UFEG RISING',dusenler:'UFEG FALLING',karsilastir:'UFEG COMPARE'};
for(const [key,title] of Object.entries(titles))messages['title.'+key]=[title,title];
const help={bonservis:['piyasa değeri (!bonservis [oyuncu adı])','market value (!bonservis [player name])'],market:['en değerli 10 oyuncu','top 10 market values'],yukselenler:['son 7 gün en çok yükselenler','largest gains over 7 days'],dusenler:['son 7 gün en çok düşenler','largest losses over 7 days'],rekor:['kariyer bonservis rekoru','career market peak'],karsilastir:['iki oyuncu (!karsilastir ad | ad)','compare players (!karsilastir name | name)'],form:['son 5 maç formu','last 5 eligible matches'],kart:['yetenek kartı ve OVR','attributes and OVR'],kariyer:['kariyer özeti','career summary']};
for(const [key,pair] of Object.entries(help))messages['help.'+key]=pair;
const contractPath='src/i18n/announcement-contract.json',contract=JSON.parse(fs.readFileSync(contractPath,'utf8'));
const group={grup:'Bonservis ve kariyer',aciklama:'Oyuncu piyasası, form, OVR, trend.',mesajlar:{}};
for(const key of Object.keys(messages)) if (/^(achievement($|\.)|badge\.|award\.|notice\.achievement$|career_badge_locked$|period$|unlocked$|locked$|(title|help)\.(rozetler|totw|oduller)$)/.test(key)) delete messages[key];
for(const key of Object.keys(contract)) if (/^career\.(achievement($|\.)|badge\.|award\.|notice\.achievement$|career_badge_locked$|period$|unlocked$|locked$|(title|help)\.(rozetler|totw|oduller)$)/.test(key)) delete contract[key];
for(const [key,[tr,en]] of Object.entries(messages)){
 const name='career.'+key;
 contract[name]=[...new Set([...tr.matchAll(/\{(\w+)\}/g)].map(m=>m[1]))].sort();
 group.mesajlar[name]={neZaman:'Kariyer komutları veya kesinleşmiş maç sonucunun özel bildirimi.',amac:'Kalıcı kariyer verilerini oyuncuya sunar.',tur:'mesaj',tr,en};
}
const chatPath='config/announcements/sohbet.json',chat=JSON.parse(fs.readFileSync(chatPath,'utf8'));
chat.mesajlar['chat.player'].tr='⟦Lv.{level} · {market}⟧ {rank} • {name} ❯ {message}';
chat.mesajlar['chat.player'].en=chat.mesajlar['chat.player'].tr;
contract['chat.player']=['level','market','message','name','rank'];
fs.writeFileSync(chatPath,JSON.stringify(chat,null,2)+'\n');
fs.writeFileSync('config/announcements/kariyer.json',JSON.stringify(group,null,2)+'\n');
fs.writeFileSync(contractPath,JSON.stringify(contract,null,2)+'\n');
