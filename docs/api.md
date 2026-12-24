# API

A webes változat minden adatot helyben, a saját gépeden ad ki. Az alapcím: `http://localhost:3000`. Minden kérés `GET`, kulcs nem kell.

> Élő adat csak akkor érkezik, amíg legalább egy oldal vagy egy `/api/stream` kapcsolat nyitva van. Ha senki nem figyel, a program nem kérdez a forrástól, és a letöltött adat az utolsó állapotot mutatja (vagy üres).

## Áttekintés

| Végpont | Mit ad | Megőrzés |
| --- | --- | --- |
| `/api/vehicles.json` | Minden jármű most | élő |
| `/api/vehicles.csv` | Ugyanez táblázatként, Excelhez | élő |
| `/api/stream` | Folyamatos frissítés (Server-Sent Events) | élő |
| `/api/track?id=` | Egy jármű utolsó, legfeljebb 180 jelentett helye | élő |
| `/api/trip?id=&day=` | Egy járat útvonala és megállói | 18 mp |
| `/api/board?id=` | Egy megálló indulásai | 25 mp |
| `/api/plan?from=&to=&at=` | Útvonaltervezés | 55 mp |
| `/api/search?q=` | Állomás és megálló keresése | 10 perc |
| `/api/alerts` | Zavarok és hírek | 3 perc |

A megőrzési időn belül ismételt kérés nem terheli a forrást, ugyanazt a választ kapod vissza.

**Egységek.** Az időpontok másodpercek 1970 óta (Unix-idő, UTC), kivéve az `updated` mezőt, ami ezredmásodperc. A késés másodperc (negatív: siet), a sebesség km/h, a távolság méter, az irány fok (0 = észak). A `day` a menetrendi nap, `ÉÉÉÉ-HH-NN` alakban: egy éjfél után közlekedő járat az előző naphoz tartozhat.

**Hibák.** Hiba esetén a válasz `{"error": "szöveg"}`, a megfelelő állapotkóddal: `400` hibás kérés, `404` nincs ilyen, `502` a forrás nem válaszol, `503` a forrás elutasít, a program szünetet tart.

## Járművek

`/api/vehicles.json` válasza: `{ "updated": 1798093372000, "vehicles": [ … ] }`

| Mező | Jelentése |
| --- | --- |
| `id` | A jármű azonosítója |
| `mode` | `train`, `hev`, `metro`, `tram`, `trolley`, `bus`, `coach` (távolsági) vagy `ferry` |
| `line`, `name`, `category`, `desc` | Vonal, a járat neve, kategória, a vonal leírása |
| `to`, `operator` | Célállomás, üzemeltető |
| `plate`, `model` | Rendszám vagy pályaszám, típus |
| `lat`, `lon`, `heading` | Hely és haladási irány |
| `speed` | A jármű által jelentett sebesség |
| `calcSpeed` | A két utolsó helyből számolt sebesség, légvonalban |
| `delay`, `reason` | Késés, és az oka, ha közölték |
| `atStop` | A megálló, ahol éppen áll |
| `next`, `nextPlatform`, `nextAt` | Következő megálló, vágánya és a várható érkezés |
| `replacement`, `cancelled` | Pótlójárat, illetve nem közlekedik |
| `estimated` | `operator`: az üzemeltető becslése; `timetable`: menetrendből számolva; üres: mért hely |
| `ts` | Mikor jelentette a helyét |
| `tripId`, `day` | A járat azonosítója és napja, a `/api/trip` kéréshez |

A JSON-ban szerepel még a `color`, a vonal színe. Bármelyik mező lehet üres (`null`), ha a forrás nem adja meg.

Példa: az öt leggyorsabb vonat, [jq](https://github.com/jqlang/jq)-val:

```sh
curl -s http://localhost:3000/api/vehicles.json |
  jq -r '[.vehicles[] | select(.mode == "train" and .speed != null)] | sort_by(-.speed)[:5][] | "\(.speed) km/h  \(.name) → \(.to)"'
```

Példa: átlagos késés percben, üzemeltetőnként, Pythonnal:

```python
import json, urllib.request
from collections import defaultdict

data = json.load(urllib.request.urlopen("http://localhost:3000/api/vehicles.json"))
delays = defaultdict(list)
for v in data["vehicles"]:
    if v["delay"] is not None:
        delays[v["operator"]].append(v["delay"] / 60)
for operator, d in sorted(delays.items()):
    print(f"{operator}: {sum(d) / len(d):.1f} perc ({len(d)} jármű)")
```

## Egy jármű nyomvonala

`/api/track?id=<jármű id>` listát ad, elemenként: `[ts, lat, lon, speed, delay]`. A nyomvonal új járatnál újrakezdődik.

## Egy járat

`/api/trip?id=<tripId>&day=<day>`. A `day` elhagyható, ekkor a mai nap.

A közös mezőkön túl (`mode`, `line`, `name`, `to`, …):

- `from`, `cancelled`, `reason`, `alerts`
- `wheelchair`, `bikes`, `occupancy`, `services`: akadálymentesség, kerékpár, zsúfoltság, szolgáltatások
- `shape`: az útvonal pontjai, `[lat, lon]`
- `stops`: megállók, ezekkel a mezőkkel: `id`, `name`, `platform`, `lat`, `lon`, `live`, `cancelled`, és az idők:

| | Érkezés | Indulás |
| --- | --- | --- |
| Menetrend | `sa` | `sd` |
| Várható | `ra` | `rd` |

## Megálló keresése és indulásai

`/api/search?q=kelenföld` legalább két betűre keres. Találatonként: `id`, `name`, `lat`, `lon`, `modes`.

Az `id` értékét add tovább: `/api/board?id=station:1:005501024`. A válasz `rows` listájában soronként a járat közös mezői, valamint `tripId`, `day`, `to`, `platform`, `sched` (menetrend), `real` (várható), `live`, `cancelled`, `reason`.

## Útvonaltervezés

`/api/plan?from=47.5005,19.0836&to=47.6824,17.6350&at=1798093800`

A `from` és a `to` magyarországi hely `lat,lon` alakban. Az `at` elhagyható, ekkor az indulás most van.

- `items`: a lehetőségek, egyenként `duration` (másodperc), `transfers` és `legs`
- `underway`: közvetlen járatok, amelyek már úton vannak oda

Egy szakasz (`legs`) mezői: `transit` (`false`: séta), `start`, `end`, `distance`, `from`, `to`, `shape`. Járatnál emellett a közös mezők, valamint `tripId`, `day`, `dest`, `live`, `schedStart`, `schedEnd`, `cancelled`, `reason`.

## Zavarok

`/api/alerts` listát ad: `id`, `title`, `text`, `kind` (`replacement`, `cancelled`, `delay`, `info`), `replacement`, `url`, `start`, `end`, `trips` (érintett járatok), `routes` (érintett vonalak).

## Folyamatos frissítés

`/api/stream` Server-Sent Events kapcsolat, három eseménnyel:

| Esemény | Tartalma |
| --- | --- |
| `status` | `{ error, updated, every }`: az utolsó hiba, az utolsó frissítés és a lekérdezés gyakorisága ezredmásodpercben |
| `snapshot` | Kapcsolódáskor a teljes kép |
| `update` | Azóta csak a változások |

A `snapshot` és az `update` alakja azonos:

- `about`: a ritkán változó adatok, a jármű rövid számával (`n`)
- `moving`: a gyakran változók, puszta számokként: `[n, lat, lon, heading, speed, calcSpeed, delay, nextAt, ts]`
- `gone`: az eltűnt járművek `n` száma

```sh
curl -N http://localhost:3000/api/stream
```
