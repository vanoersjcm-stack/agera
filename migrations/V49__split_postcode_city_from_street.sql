-- Agera Suite - V49: V48 left "Molenweg 65, 2511 OG Den Haag" whole in street; split off house number, postal code and city.
BEGIN;
UPDATE clients c SET street = p.m[1], house_number = p.m[2], suite_number = NULLIF(p.m[3], ''),
       postal_code = COALESCE(c.postal_code, p.m[4]), city = COALESCE(NULLIF(btrim(c.city), ''), p.m[5])
  FROM (SELECT id, regexp_match(street, '^(.*[^\s,])\s+(\d{1,5})\s*[-/]?\s*([A-Za-z]{0,3}),\s*(\d{4}\s?[A-Za-z]{2}|\d{5})\s+(.+)$') AS m
          FROM clients WHERE house_number IS NULL AND street IS NOT NULL) p
 WHERE c.id = p.id AND p.m IS NOT NULL;
UPDATE stores s SET street = p.m[1], house_number = p.m[2], suite_number = NULLIF(p.m[3], ''),
       postal_code = COALESCE(s.postal_code, p.m[4]), city = COALESCE(NULLIF(btrim(s.city), ''), p.m[5])
  FROM (SELECT id, regexp_match(street, '^(.*[^\s,])\s+(\d{1,5})\s*[-/]?\s*([A-Za-z]{0,3}),\s*(\d{4}\s?[A-Za-z]{2}|\d{5})\s+(.+)$') AS m
          FROM stores WHERE house_number IS NULL AND street IS NOT NULL) p
 WHERE s.id = p.id AND p.m IS NOT NULL;
COMMIT;
