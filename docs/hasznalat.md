# Használat

Ez a webes változat leírása. A telefonos appok ugyanezeket az adatokat mutatják, saját menükkel:

![Az Android-app: útvonal, keresés, zavarok, statisztika és sötét mód](kepek/android-2.jpg)

## A térkép

- **Szín és felirat:** a jármű a vonala színét viseli. Közelítve megjelenik a vonal száma is: vonatnál a leghamarabb, busznál csak egészen közelről.
- **Piros keret:** a jármű legalább 5 percet késik.
- **Halványabb jel:** a hely becsült vagy menetrendből számolt, nem mért. A metrók mindig ilyenek.
- **Szűrés:** a felső gombokkal járműtípusokat kapcsolhatsz ki és be. A beállítást a böngésző megjegyzi.
- **„i” gomb, jobbra lent:** a térkép forrásai. Az OpenStreetMap kéri a feltüntetésüket, ezért a gomb maradjon meg.

## Járművek

A lista azokat a járműveket mutatja, amelyek éppen a térképen látszanak, a legtöbbet késővel az élen. Ha rákattintasz egyre, itt vagy a térképen, az adatlapja nyílik meg.

## Egy járat adatlapja

Fent a késés, a sebesség és a végállomásra érkezés ideje látszik, alatta:

| Sor | Mit jelent |
| --- | --- |
| GPS-helyzet | Hány másodperce jelentette a jármű a helyét. Egy percen túl már réginek számít. |
| Következő megálló, Végállomás | Várható idő, és mennyi van még hátra az útvonalon mérve |
| Teljes út | Hossz, menetidő és menetrend szerinti átlagsebesség |
| Számított sebesség | A két utolsó jelentett hely alapján, légvonalban. Kanyarban ezért kisebb lehet a valódinál. |
| Elmúlt 5 perc, Legnagyobb mért | A jármű által jelentett sebességekből, amióta a program figyeli |

A megállók listájában a vastag idő a várható, az áthúzott az eredeti menetrend. Megállóra kattintva az ottani indulások nyílnak meg.

**„A GPS és a megállóadat eltér”:** az üzemeltető megállóadata mást mond, mint a jármű helye (vonatnál és HÉV-nél 300, másnál 120 méter fölött). A doboz azt is kiírja, melyiknek érdemes hinni: friss GPS-nél a GPS-nek, réginél a megállóadatnak.

## Fókusz és 3D fókusz

- **Fókusz:** a térkép felülnézetben követi a járművet, és csak az ő útvonalát mutatja, a haladási iránnyal.
- **3D fókusz:** ugyanez megdöntött térképen, 3D járművel. Húzással körbenézhetsz, jobb gombbal forgathatod.
- Ha elhúztad a térképet, a **Vissza a járműhöz** gomb visszavisz. Kilépés: a bezárás gomb vagy az `Esc`.
- Ha a jármű a végállomáson új járatként indul tovább, a fókusz vele megy.

A 3D modell a járműtípushoz hasonlít, de nem az adott jármű pontos mása, és nagyobb a valódinál, hogy jól látsszon. Két jelentés között a mozgása becsült.

## Keresés

Egy mezőben kereshetsz állomást, megállót, vonalszámot, vonatszámot vagy vonatnevet, illetve rendszámot. Járművet csak akkor talál, ha az éppen úton van.

## Útvonal

1. Add meg a **Honnan** és a **Hová** mezőt. A célkereszt a jelenlegi helyedet írja be, a két nyíl megfordítja az irányt.
2. Válassz indulási időt, vagy maradjon az **Indulás most**. Az **Átszállás nélkül** csak a közvetlen járatokat hagyja meg.
3. A térképen csak azok a járművek maradnak, amelyek odavisznek.

A **Már úton vannak oda** rész a közvetlen járatokat mutatja, amelyek már elindultak. Ezek akkor hasznosak, ha valakit vársz, vagy útközben szállnál fel.

## Zavarok

Pótlások, kimaradó járatok, forgalmi hírek és a késések okai, külön a most érvényes és a később várható. A MÁV a kimaradást néha csak szöveges hírben közli, miközben a menetrend változatlan. A TransTrack az ilyen híreket a járathoz köti, így az adatlapon és az indulásoknál is látszik.

## Statisztika

Járműtípusonként a járművek száma, az átlagos késés, az 5 percen belül közlekedők aránya és a mozgó járművek átlagsebessége, a késések okai, valamint a leggyorsabb és a legtöbbet késő járművek. Az alján töltheted le a teljes adatot. A mezők leírása: [API](api.md).
