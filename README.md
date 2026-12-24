<div align="center">

<img src="transtrack-rust/web/icon.svg" width="96" alt="">

# TransTrack

**Élő térkép a magyar közlekedésről.**
Vonat, HÉV, metró, villamos, troli, busz és hajó egy helyen: hol jár, hová tart, melyik vágányról indul, és mennyit késik.

[Indítás](#indítás) · [Használat](docs/hasznalat.md) · [Telefonos appok](transtrack-mobile/README.md) · [API](docs/api.md) · [Hogyan működik](docs/felepites.md)

</div>

![A térkép Budapest környékén, bal oldalt a legtöbbet késő járatokkal](docs/kepek/terkep.jpg)

## Mit tud

- **Élő térkép:** minden jármű helye, iránya, sebessége és késése, járműtípus szerint szűrhetően.
- **Járat adatlapja:** a teljes útvonal megállónként, tervezett és várható idővel, vágánnyal, a késés okával, a hátralévő távolsággal és az átlagsebességgel.
- **Fókusz és 3D fókusz:** a térkép egyetlen járművet követ, felülnézetben vagy 3D-ben.
- **Indulások:** bármelyik állomás vagy megálló következő járatai, vágánnyal és késéssel.
- **Útvonaltervező:** honnan hová, átszállással együtt. A már úton lévő közvetlen járatokat is mutatja.
- **Zavarok:** kimaradások, pótlások és forgalmi hírek.
- **Statisztika és letöltés:** pontosság és átlagsebesség az egész országra, a nyers adat pedig CSV-ben és JSON-ban.

| Egy járat adatlapja | Az ország most |
| --- | --- |
| ![Egy vonat adatlapja az útvonalával](docs/kepek/jarat.jpg) | ![Országos statisztika járműtípusonként](docs/kepek/statisztika.jpg) |

## Indítás

Egyetlen dolog kell hozzá: a [Rust](https://rustup.rs) (1.82 vagy újabb). API-kulcs nem kell.

```sh
git clone https://github.com/TheRealMagyar/TransTrack.git
cd TransTrack/transtrack-rust
cargo run --release
```

Ezután nyisd meg: <http://localhost:3000>. A nyitóoldalról a „Launch app” gomb viszi a térképre (<http://localhost:3000/app>). Az első fordítás pár perc, utána azonnal indul. Leállítás: `Ctrl+C`.

Másik port, elérés telefonról ugyanazon a wifin: [beállítások](docs/fejlesztes.md#beállítások).

## Telefonon

Az Android- és az iOS-app önállóan működik, nem kell hozzá futó szerver. Angolul is tud, és internet nélkül a mentett adatokat mutatja. Androidra [innen töltheted le](https://github.com/TheRealMagyar/TransTrack/releases/latest/download/TransTrack.apk), iPhone-ra [itt a fájl](https://github.com/TheRealMagyar/TransTrack/releases/latest/download/TransTrack.ipa), amelyet a saját Apple-fiókoddal kell aláírnod: [iPhone-telepítés lépésről lépésre](docs/iphone-telepites.md). A fordítás és a részletek: [transtrack-mobile/README.md](transtrack-mobile/README.md).

![Az Android-app: térkép, járműlista, adatlap, fókusz és 3D](docs/kepek/android-1.jpg)

## Mi hol van

| Mappa | Mi ez |
| --- | --- |
| [`transtrack-rust/`](transtrack-rust) | A webes változat: Rust kiszolgáló, benne a böngészős felülettel |
| [`transtrack-mobile/`](transtrack-mobile) | Az Android- és iOS-app, közös Rust adatmotorral |
| [`docs/`](docs) | Dokumentáció |

## Dokumentáció

- [Használat](docs/hasznalat.md): mit jelentenek a színek és a számok, mire figyelj
- [Telepítés iPhone-ra](docs/iphone-telepites.md): kész fájlból vagy Xcode-dal
- [API](docs/api.md): minden végpont és mező, ha számolni szeretnél az adatokból
- [Hogyan működik](docs/felepites.md): az adat útja a forrástól a képernyőig
- [Adatforrás](docs/adatforras.md): honnan jön az adat, mennyire friss, mik a korlátai
- [Fejlesztés](docs/fejlesztes.md): beállítások, tesztek, hibakeresés

## Jó tudni

- **Az adat nem másodpercre pontos.** A járművek maguk is csak időnként jelentkeznek be, ezért a látott hely általában 15–50 másodperces. A pontos kora az adatlapon olvasható.
- **A metrók helye számított.** Élő metróhelyzet nincs a forrásban, ezért a menetrendből jön.
- **A forrás nem hivatalos fejlesztői felület.** A MÁVPlusz utazástervező háttérrendszere bármikor megváltozhat. Nyilvános kiadás előtt kérj hozzáférést a MÁV-tól: [részletek](docs/adatforras.md#nyilvános-kiadás-előtt).

## Források és licencek

- Járműadatok: MÁVPlusz
- Térkép: © [OpenStreetMap](https://www.openstreetmap.org/copyright) közreműködők, [OpenFreeMap](https://openfreemap.org), © [OpenMapTiles](https://openmaptiles.org)
- Térképkezelő: [MapLibre GL JS](https://maplibre.org) (BSD-3-Clause), [three.js](https://threejs.org) (MIT)
- Betűtípus: Red Hat (OFL). Ikonok: [Lucide](https://lucide.dev) (ISC), iOS-en SF Symbols

A könyvtárak licencei a [`transtrack-rust/web/vendor/`](transtrack-rust/web/vendor) mappában vannak.
