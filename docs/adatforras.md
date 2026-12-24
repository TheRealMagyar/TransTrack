# Adatforrás

## Honnan jön

A járművek, menetrendek, vágányok és hírek a **MÁVPlusz** utazástervező háttérrendszeréből érkeznek (OpenTripPlanner, GraphQL). Egy helyen adja a MÁV, a GYSEV, a HÉV, a Volán, a BKK és több városi szolgáltató járatait. Kulcs nem kell hozzá.

A térképkép a webes változatban az OpenStreetMaptől, a 3D nézetben és a telefonos appokban az OpenFreeMaptől jön.

## Mennyire friss

A TransTrack 20 másodpercenként kérdez, de a járművek ennél ritkábban jelentkezhetnek be: a vonatok nagyjából percenként, a buszok 10–30 másodpercenként. Ezért a látott hely általában 15–50 másodperces. Gyakoribb lekérdezéstől sem lenne frissebb, viszont a forrás könnyebben elutasítana.

## Korlátok

- **Metró:** nincs élő helyzet, a hely és az idő a menetrendből jön. Üzemzavart ezért a térkép nem mutat, legfeljebb a hírek.
- **Késés oka, vágány, zsúfoltság:** csak akkor látszik, ha az üzemeltető közli.
- **Kimaradás:** előfordul, hogy csak szöveges hírben szerepel. A program ezt felismeri, de a felismerés szavakon alapul, így tévedhet.
- **Változás:** a felület nem dokumentált. Ha a MÁV átalakítja, a TransTrack javításra szorulhat.

## Nyilvános kiadás előtt

Ez nem hivatalosan közzétett fejlesztői felület. Saját használaton túl, például nyilvános weboldal vagy áruházi app előtt, **kérj hozzáférést a MÁV-tól**: <https://nap.mavcsoport.hu/igenybejelento.php>. Az űrlapon a hivatalos menetrendi és valós idejű adatokat (GTFS és GTFS-RT) igényelheted. A BKK saját nyílt adatai: <https://opendata.bkk.hu>.

A hivatalos adatra váltáshoz a `source.rs`, a `raw.rs` és a `model.rs` átírása kell, a felület maradhat.
