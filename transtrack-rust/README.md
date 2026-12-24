# TransTrack

Élő térkép a magyar közlekedésről: vonat, HÉV, metró, villamos, troli, helyi és távolsági busz.

## Indítás

1. Telepítsd a Rustot, ha még nincs: https://rustup.rs
2. Nyiss egy terminált ebben a mappában, és futtasd: `cargo run --release`
3. Nyisd meg: http://localhost:3000, és kattints a „Launch app” gombra. A térkép közvetlenül is elérhető: http://localhost:3000/app

Az első fordítás egy-két perc, utána azonnal indul. Az elkészült program egyetlen fájl (`target/release/transtrack`), a felület is benne van, így bárhová átmásolható. Nem kell hozzá API-kulcs. Leállítás: Ctrl+C.

**Telefonról, ugyanazon a wifin:** másold az `.env.example` fájlt `.env` néven, írd bele, hogy `HOST=0.0.0.0`, indítsd újra, majd a telefonon nyisd meg a `http://<a géped IP-címe>:3000` címet.

## Mit mutat

- Minden jármű helye, iránya, sebessége, késése, a késés oka, a következő megálló és a vágány.
- Járatra kattintva a teljes útvonal, megállónként tervezett és várható idővel, vágánnyal, kimaradással, plusz számított adatok: hátralévő távolság és idő, átlagsebesség, legnagyobb mért sebesség.
- **Fókusz:** a járat adatlapján lévő gomb felülnézetben követi a kiválasztott járművet. Csak az útvonalát mutatja, nyilakkal jelölve a haladási irányt, a két végállomást és a következő megállót.
- A fókusz a végállomáson is a járművel marad: ha a GPS szerint befejezte az utat és új járatként indul vissza, az új útvonalon követi tovább.
- **3D fókusz:** ugyanez megdöntött térképen, 3D járművel. Húzással körbenézhetsz, jobb gombbal forgathatod.
- Állomásra vagy megállóra keresve az induló járatok vágánnyal és késéssel.
- **Útvonal:** add meg, honnan hová mennél. Megmutatja az induló és a már úton lévő járatokat átszállással együtt, és a térképen csak az odavezető járművek maradnak.
- Zavarok: pótlások, kimaradások, forgalmi hírek.
- Statisztika az egész országról. Minden adat letölthető: `/api/vehicles.csv` és `/api/vehicles.json`.

## Amit érdemes tudni

- **Frissesség.** 20 másodpercenként kér új adatot (`POLL_SECONDS`, legalább 10), de csak amíg nyitva van az oldal. A járművek ritkábban jelentkeznek be, ezért a látott hely általában 15–50 másodperces. A pontos kora a járat adatlapján olvasható.
- **Mozgás a térképen.** A vonatok kb. percenként, a buszok 10–30 másodpercenként küldenek helyzetet. A nagy térképen a jármű egyenletesen siklik az új helyére, ezért a kép a legutóbbi jelentés mögött jár: a buszok többnyire pár tíz vagy száz, a vonatok pár száz méterrel, néha 1-2 kilométerrel. Az adatlap mindig a legfrissebb adatot írja ki.
- **Mozgás fókuszban.** A 2D fókusz a pontos helyhez igazodik. A 3D fókusz a látványhoz: egyenletes sebességgel halad, csak megállóban áll meg, és finoman, a sebességén keresztül igazodik a valódi helyzethez, ezért attól pár száz méterrel, gyors járműnél néha egy kilométernél is többel eltérhet.
- **Ha a MÁVPlusz elutasít (403).** A program ilyenkor semmit nem kérdez tőle 1 percig, majd egyre hosszabb, legfeljebb félórás szünetekkel próbálkozik, és közben az utolsó ismert helyzetet mutatja.
- **3D nézet.** Két jelentés között a jármű a legutóbbi sebességével gurul tovább az útvonalán, ezért a mozgása becsült. A modell a járműtípushoz hasonló, de nem az adott jármű pontos mása, és a láthatóság miatt nagyobb a valódinál.
- **Hibás helyzetek.** A forrás néha régi helyet küld új időponttal. Ha egy jármű hirtelen visszaugrana, vagy lehetetlenül messzire kerülne, az app megvárja a következő jelentést, és csak akkor hiszi el, ha az is megerősíti.
- **GPS és megállóadat.** Az adatlap kiírja, hány másodperces a jármű helyzete, és szól, ha a megállóadat mást mond, mint a GPS (vonatnál 300 m, másnál 120 m eltérés fölött). Egy percnél frissebb GPS-nek hisz inkább, réginél a megállóadatnak.
- **Metró.** Élő metróhelyzetet senki nem tesz közzé ebben a forrásban. A metrók helyét a menetrendből számolja, halványabb színnel jelöli.
- **Számított sebesség.** Az utolsó két jelentett hely légvonalbeli távolságából jön, ezért kanyarban kisebb lehet a valódinál.
- **Adatforrás.** A MÁVPlusz utazástervező háttérrendszere. Ez nem hivatalosan közzétett fejlesztői felület: bármikor megváltozhat vagy lezárhatják. Ha nyilvános oldalt csinálnál belőle, előbb kérj hozzáférést a MÁV-tól: https://nap.mavcsoport.hu/igenybejelento.php

## Források és licencek

A térképen a jobb alsó „i” gomb is megmutatja a térkép forrásait. Az OpenStreetMap ezt a térképnél kéri, ezért a gomb maradjon meg.

- Térképadatok: © [OpenStreetMap](https://www.openstreetmap.org/copyright) közreműködők
- 3D térkép: [OpenFreeMap](https://openfreemap.org), © [OpenMapTiles](https://openmaptiles.org)
- Járműadatok: MÁVPlusz
- Térképkezelő: MapLibre GL JS, three.js. Betűtípus: Red Hat. Ikonok: Lucide. A licencek a `web/vendor/` mappában vannak.

## Felépítés

- `src/`: a Rust kiszolgáló. Egyszer kéri le és egyszer írja le az adatot, akárhány oldal van nyitva, és csak a változásokat küldi tovább.
- `web/`: a böngészőben futó felület, a programba fordítva. A járműveket a videokártya rajzolja (`vehicles.js`).
- `cargo test` futtatja a teszteket.
