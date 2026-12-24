# Hogyan működik

```mermaid
flowchart LR
    M[MÁVPlusz] -->|20 mp-enként| R1
    M -->|20 mp-enként| R2
    subgraph web [Webes változat]
        R1[Rust kiszolgáló] -->|csak a változások| B[Böngésző]
    end
    subgraph app [Telefonos app]
        R2[Rust adatmotor] --> W[Térképoldal]
        W --> N[Natív menük]
    end
    O[OpenStreetMap, OpenFreeMap] -->|térképkép| B
    O -->|térképkép| W
```

A két változat ugyanazt az adatkezelést használja, de külön másolatban: a `transtrack-rust/src` és a `transtrack-mobile/core/src` fájljai nagyrészt azonosak. **Ha az egyikben hibát javítasz, a másikban is javítsd.**

## Az adat útja

1. **Lekérdezés** (`source.rs`): 20 másodpercenként egyetlen kérés hozza az ország összes járművét. A járatok, indulások és útvonalak csak akkor töltődnek le, ha megnyitod őket.
2. **Értelmezés** (`raw.rs`, `model.rs`): a nyers mezőkből lesz vonalnév, szín, késés, vágány. A hírek szövegéből itt derül ki, hogy kimaradásról vagy pótlásról szólnak.
3. **Metró** (`metro.rs`): a menetrendből és a pálya vonalából kiszámolja, hol jár most az egyes szerelvény.
4. **Összevetés** (`live.rs`): a program összehasonlítja az új képet az előzővel, és csak a különbséget küldi tovább. Tárolja a nyomvonalat, és kiszámolja a sebességet.
5. **Rajzolás** (`web/vehicles.js`): a járműveket a videokártya rajzolja, és két jelentés között folyamatosan csúsztatja őket.

## Védelem a hibás adatok ellen

- **Régi hely új időponttal.** A forrás néha újraküld egy korábbi helyzetet. Ha egy jármű hirtelen visszaugrana vagy lehetetlenül messzire kerülne, a program megvárja a következő jelentést, és csak akkor fogadja el, ha az is megerősíti.
- **Kimaradás csak szövegben.** Ha a hír szerint a vonat nem közlekedik, de a menetrend változatlan, a hír számít.
- **Ellentmondó megállóadat.** Az adatlap szól, ha a GPS és a megállóadat mást mond.

## Kímélet a forrással

- Ha senki nem nézi az oldalt, vagy az app a háttérben van, nincs lekérdezés.
- Akárhány oldal van nyitva, a forrás ugyanannyi járműlekérdezést kap.
- A kérések sorban állnak: négy mehet egyszerre, utána másodpercenként egy.
- Elutasításnál (403 vagy 429) a program 1 percre teljesen elhallgat. Ha újra elutasítják, a szünet duplázódik, legfeljebb fél óráig, vagy ameddig a forrás kéri (legfeljebb egy óráig). Közben az utolsó ismert helyzet látszik.

## Webes változat: `transtrack-rust/`

| Fájl | Feladata |
| --- | --- |
| `src/main.rs` | Webkiszolgáló, végpontok, beállítások |
| `src/live.rs` | Élő kép, változások, nyomvonalak, CSV és JSON |
| `src/source.rs` | A MÁVPlusz lekérdezései, sorban állás, szünet |
| `src/raw.rs`, `src/model.rs` | A nyers válasz és a belőle készült adat |
| `src/metro.rs` | Metrók helye a menetrendből |
| `src/geo.rs` | Távolságok, helyzet egy útvonalon |
| `web/app.js` | A böngészős felület |
| `web/vehicles.js` | Járművek rajzolása WebGL-lel |
| `web/focus.js` | 3D fókusz |
| `web/motion.js` | A jármű mozgása fókuszban: egyenletes haladás az útvonalon |
| `web/nyito.html` | Nyitóoldal a gyökércímen; maga az app a `/app` címen van |
| `web/geo.js` | Számítások az útvonal mentén |

A `web/` mappa fordításkor a programba kerül. Az elkészült `target/release/transtrack` egyetlen fájl, amely önmagában futtatható.

## Telefonos appok: `transtrack-mobile/`

| Mappa | Feladata |
| --- | --- |
| `core/` | Az adatmotor. Nem nyit portot: az app útvonal szerint kérdezi, például `/api/trip?id=…` |
| `web/` | A térkép és a számítások, egy beágyazott weboldalon |
| `ios/` | SwiftUI menük, Liquid Glass |
| `android/` | Jetpack Compose menük |

A natív képernyők a `TT.ask` hívással kérnek adatot a térképoldaltól (`web/app.js`, a fájl végén), amely kész szövegeket ad vissza. Ezért a két app ugyanazt mutatja. Az adatmotort iOS-en C-felületen (`tt_request`), Androidon JNI-n (`Core.request`) érik el.

A `core/` nem ad `vehicles.json` és `vehicles.csv` letöltést, és folyamatos kapcsolat helyett az `/api/events` kérésre adja vissza a legutóbbi hívás óta történt változásokat.
