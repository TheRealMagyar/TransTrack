# Fejlesztés

## Webes változat

```sh
cd transtrack-rust
cargo run --release   # indítás: http://localhost:3000
cargo test            # tesztek
```

A `web/` mappa a programba fordul, ezért a felület módosítása után is újra kell indítani.

### Beállítások

Másold az `.env.example` fájlt `.env` néven a `transtrack-rust` mappában, vagy add meg környezeti változóként. A programot abból a mappából indítsd, ahol az `.env` van.

| Név | Alapérték | Jelentése |
| --- | --- | --- |
| `PORT` | `3000` | A kiszolgáló portja |
| `HOST` | `127.0.0.1` | `0.0.0.0` esetén a hálózatod többi eszköze is eléri |
| `POLL_SECONDS` | `20` | Lekérdezés gyakorisága, legalább 10 |

**Telefonról, ugyanazon a wifin:** állítsd be, hogy `HOST=0.0.0.0`, indítsd újra, majd a telefonon nyisd meg a `http://<a géped IP-címe>:3000` címet. Jelszó nincs, ezért csak megbízható hálózaton használd.

## Telefonos appok

A telepítés és a fordítás: [transtrack-mobile/README.md](../transtrack-mobile/README.md). Fejlesztés közben a térkép böngészőben is megnézhető:

```sh
cd transtrack-mobile/core
cargo run --example preview   # http://localhost:3030
cargo test
```

Az Android- és iOS-app fordítását leíró munkafolyamat a `transtrack-mobile/.github/workflows/apps.yml` fájlban van. **A GitHub ezt itt nem futtatja**, mert csak a repó gyökerében lévő `.github/workflows` mappát figyeli.

## Mi ne kerüljön a repóba

A `.gitignore` kizárja a fordítási eredményeket (`target/`, `build/`), a kézi mentéseket (`mentett-elozo*`), a csomagokat (`.zip`, `.apk`), a naplókat és az `.env` fájlt. A fordítási eredményekben a géped útvonalai, e-mail-címed és tokenek is benne lehetnek, ezért soha ne töltsd fel őket. Régi változathoz nem kell mentés, a git megőrzi:

```sh
git log --oneline              # változatok listája
git show <azonosító>:<fájl>    # egy fájl régi tartalma
```

## Hibakeresés

| Jelenség | Mit tehetsz |
| --- | --- |
| „A 3000-as port nem nyitható meg” | Már fut egy példány, vagy más használja a portot. Indítsd másikon: `PORT=3010 cargo run --release` |
| „A MÁVPlusz most nem ad adatot (403)” | A forrás túl sok kérést kapott. Várj, a program magától újrapróbálja. Ne futtass több példányt egyszerre. |
| „A MÁVPlusz most nem elérhető” | Ellenőrizd az internetkapcsolatot. A részletes ok a terminálban olvasható. |
| Üres a `vehicles.json` | Nyisd meg az oldalt is: figyelő nélkül nincs lekérdezés |
| „értelmezhetetlen választ adott” | Valószínűleg megváltozott a forrás. A terminál kiírja, melyik mezőnél. |
