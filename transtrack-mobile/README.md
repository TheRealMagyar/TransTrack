# TransTrack telefonra

Élő térkép a magyar közlekedésről, Android és iOS appként. Szerver nem kell hozzá: az adatmotor a telefonban fut, és közvetlenül a MÁVPlusztól kér adatot, csak amíg az app meg van nyitva.

## Android

**Telepítés:** a telefonon töltsd le a [TransTrack.apk](https://github.com/TheRealMagyar/TransTrack/releases/latest/download/TransTrack.apk) fájlt, nyisd meg, és engedélyezd az ismeretlen forrásból telepítést. Android 8 vagy újabb, 64 bites telefon kell.

**Fordítás:** [Rust](https://rustup.rs) és az Android SDK (benne az NDK 28.2.13676358) kell hozzá, Macen vagy Linuxon. Az `android` mappában: `./gradlew assembleRelease`. Vagy nyisd meg a mappát Android Studióban.

A csomag a fordító gép próbakulcsával van aláírva. Más gépen fordított változat ezért csak törlés után telepíthető rá, a Google Playhez pedig saját kulcs kell.

## iOS

iOS 26 vagy újabb kell hozzá, mert a felület a Liquid Glass elemeire épül.

**Telepítés kész fájlból:** töltsd le a [TransTrack.ipa](https://github.com/TheRealMagyar/TransTrack/releases/latest/download/TransTrack.ipa) fájlt a gépedre, és telepítsd a [Sideloadlyval](https://sideloadly.io) vagy az [AltStore-ral](https://altstore.io). A fájl aláíratlan, ezért ezek a programok a te Apple-fiókoddal írják alá. Ha a telefon kéri, kapcsold be rajta a Fejlesztői módot (Beállítások, Adatvédelem és biztonság).

**Fordítás Macen:**

1. Telepítsd az Xcode 26-ot vagy újabbat és a [Rustot](https://rustup.rs).
2. Nyisd meg az `ios/TransTrack.xcodeproj` fájlt.
3. A saját iPhone-odhoz: a TransTrack target **Signing & Capabilities** lapján válaszd ki az Apple-fiókodat (Team). Ha az azonosító foglalt, írd át.
4. Válaszd ki a telefont vagy egy szimulátort, és nyomd meg a Futtatás gombot.

Ingyenes Apple-fiókkal a telepített app mindkét módon 7 napig működik, utána meg kell újítani vagy újra kell telepíteni. App Store-hoz vagy TestFlighthoz fizetős fejlesztői fiók kell.

## Fordítás a felhőben

A `.github/workflows/apps.yml` a GitHub gépein lefordítja mindkét appot, és iPhone-szimulátorban képernyőképeket készít. Az eredmény a futás oldalán, az Artifacts résznél tölthető le.

## Nyelv

Az app alapból magyar. Angolra az **Adatok** lapon lehet váltani, iPhone-on a jobb felső földgömb ikonnal az **Útvonal** és a **Zavarok** lapon is. A magyar szövegek a kódban vannak (`say("…")`), az angol megfelelőjük a `web/en.json` fájlban. A megállók neve és a MÁV közleményei angolul is magyarul jelennek meg, mert a forrás csak így adja.

## Offline mód

Internet nélkül az app a telefonra mentett adatokat mutatja, és kiírja, hogy offline módban van, és mikoriak az adatok. Mentve van:

- a járművek utolsó ismert helyzete és a zavarok,
- minden járat, indulási tábla, útvonal és keresés, amit egyszer már megnyitottál,
- a térkép azon részei, amelyeket már láttál (legfeljebb 120 MB; a heti térképfrissítés után is megmaradnak).

Amit még nem nyitottál meg, ahhoz internet kell. Ha visszajön a kapcsolat, az app magától vált élő adatokra.

## Felépítés

- `core/`: az adatmotor Rustban, az offline mentéssel együtt (`store.rs`). Fájlt és adatot is kérésre ad (`/api/trip?id=…`), portot nem nyit.
- `web/`: a térkép (MapLibre, three.js) és minden számítás. A natív képernyők a `TT.ask` hívással innen kapják a kész szövegeket, ezért a két app mindig ugyanazt mutatja.
- `ios/`: SwiftUI felület.
- `android/`: Jetpack Compose felület.

A térkép böngészőben is megnézhető: `cd core && cargo run --example preview`, majd http://localhost:3030. Tesztek: `cd core && cargo test`.

## Amit érdemes tudni

- **Adatforrás.** A MÁVPlusz utazástervező háttérrendszere, ami nem hivatalosan közzétett felület: megváltozhat vagy lezárhatják. Mielőtt boltban kiadnád az appot, kérj hozzáférést a MÁV-tól: https://nap.mavcsoport.hu/igenybejelento.php
- **Frissesség.** 20 másodpercenként kér új adatot. A járművek ritkábban jelentkeznek be, a pontos kor a járat adatlapján olvasható. A metrók helyét a menetrendből számolja.
- **Források.** Térkép: [OpenFreeMap](https://openfreemap.org), © [OpenMapTiles](https://openmaptiles.org), © [OpenStreetMap](https://www.openstreetmap.org/copyright). Betűtípus: Red Hat. Ikonok: Lucide, iOS-en SF Symbols. A licencek a `web/vendor/` mappában vannak.
