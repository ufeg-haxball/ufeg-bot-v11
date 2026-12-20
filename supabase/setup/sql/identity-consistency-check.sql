-- 01 SQL calistirildiktan sonra OKUMA AMACLI guvenlik ve veri kontrolu.
-- auth.users veya sir gibi alanlari ekrana cikartmaz.
SELECT
  has_function_privilege('anon','public.hb_login_lookup(text,text)','EXECUTE')
      AS anon_login_rpc_yetkisi_olmamalı,
  has_function_privilege('authenticated','public.hb_password_copy_get(uuid,text)','EXECUTE')
      AS oyuncu_sifre_rpc_yetkisi_olmamalı,
  has_function_privilege('service_role','public.hb_login_lookup(text,text)','EXECUTE')
      AS server_login_rpc_yetkisi_olmali,
  has_table_privilege('anon','hb_identity.credential_copies','SELECT')
      AS anon_sifre_tablo_okuma_yetkisi_olmamalı;

SELECT (SELECT count(*) FROM hb_identity.profiles) AS oda_hesabi,
       (SELECT count(*) FROM hb_identity.auth_links WHERE revoked=false) AS aktif_auth,
       (SELECT count(*) FROM hb_identity.nickname_claims WHERE state='active') AS korunan_nick,
       (SELECT count(*) FROM hb_identity.nickname_claims WHERE state='pending') AS yarim_kalan_koruma;

-- Bunlar 0 satir donmelidir:
SELECT uid,count(*) AS aktif_auth_sayisi FROM hb_identity.auth_links
  WHERE revoked=false GROUP BY uid HAVING count(*) > 1;
SELECT uid,count(*) AS korunan_nick_sayisi FROM hb_identity.nickname_claims
  GROUP BY uid HAVING count(*) > 1;
SELECT p.uid FROM hb_identity.profiles p
  LEFT JOIN hb_identity.nickname_claims n ON n.uid=p.uid AND n.state='active'
  WHERE p.password_protected AND n.uid IS NULL;
