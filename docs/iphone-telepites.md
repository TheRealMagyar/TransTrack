# Telepítés iPhone-ra

Az app nincs az App Store-ban, ezért kétféleképpen teheted fel. Mindkettő ingyenes, és **iOS 26 vagy újabb** kell hozzá.

| | Kinek jó | Mi kell hozzá |
| --- | --- | --- |
| [Kész fájlból, Sideloadlyval](#kész-fájlból-sideloadlyval) | Ha csak használni szeretnéd | Windowsos gép vagy Mac, kábel, Apple-fiók |
| [Xcode-dal](#xcode-dal-macen) | Ha a kódot is módosítanád | Mac, Xcode 26 vagy újabb, Rust, Apple-fiók |

Ingyenes Apple-fiókkal az app **7 napig működik**, utána [meg kell újítani](#mi-történik-7-nap-után).

## Kész fájlból, Sideloadlyval

A letölthető fájl aláíratlan. Az iPhone csak aláírt appot futtat, ezért a [Sideloadly](https://sideloadly.io) a te Apple-fiókoddal írja alá telepítéskor.

> **Mielőtt belevágsz:** a Sideloadly nem az Apple programja, és meg kell adnod benne az Apple-fiókod adatait. A készítői [azt írják](https://sideloadly.io/faq), hogy ezek csak az Apple szervereire jutnak el. Ha biztosra mennél, használj hozzá külön Apple-fiókot. Csak a `sideloadly.io` oldalról töltsd le, mert hasonló nevű más oldalak is vannak.

1. A számítógépen töltsd le a [TransTrack.ipa](https://github.com/TheRealMagyar/TransTrack/releases/latest/download/TransTrack.ipa) fájlt.
2. Telepítsd a [Sideloadlyt](https://sideloadly.io). **Windowson** az iTunes és az iCloud Apple oldaláról letölthető változata is kell. Ha a Microsoft Store-ból vannak meg, előbb azokat távolítsd el.
3. Kösd a géphez az iPhone-t kábellel, oldd fel, és ha megkérdezi, bízz meg a számítógépben.
4. Húzd a `TransTrack.ipa` fájlt a Sideloadly ablakába, írd be az Apple-fiókodat, és indítsd el a telepítést a **Start** gombbal.
5. Végezd el az iPhone-on az [első indítás](#első-indítás-előtt) lépéseit.

## Xcode-dal, Macen

1. Telepítsd az Xcode 26-ot vagy újabbat és a [Rustot](https://rustup.rs).
2. Töltsd le a kódot, és nyisd meg a projektet:

   ```sh
   git clone https://github.com/TheRealMagyar/TransTrack.git
   open TransTrack/transtrack-mobile/ios/TransTrack.xcodeproj
   ```

3. A TransTrack target **Signing & Capabilities** lapján válaszd ki az Apple-fiókodat (**Team**). Ha az azonosító foglalt, írd át a **Bundle Identifier** mezőt valami egyedire.
4. Kösd a Machez az iPhone-t, válaszd ki felül, és nyomd meg a **Futtatás** gombot.
5. Végezd el az iPhone-on az [első indítás](#első-indítás-előtt) lépéseit.

A kiválasztott Team bekerül a `project.pbxproj` fájlba. Ha módosítást küldesz a repóba, ezt a sort hagyd ki belőle.

## Első indítás előtt

**Fejlesztői mód.** Enélkül az iPhone nem futtat így telepített appot.

1. Nyisd meg: **Beállítások → Adatvédelem és biztonság → Fejlesztői mód**, és kapcsold be. A menüpont csak azután jelenik meg, hogy a telefont már összekapcsoltad egy fejlesztői vagy telepítőprogrammal.
2. A telefon újraindul. Feloldás után erősítsd meg a bekapcsolást, és add meg a kódodat.

A fejlesztői mód az Apple szerint [csökkenti a készülék védelmét](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device). Ugyanitt ki is kapcsolhatod, de akkor az app sem indul el.

**Megbízható fejlesztő.** Ha az app indításakor az iPhone nem megbízható fejlesztőre figyelmeztet, nyisd meg: **Beállítások → Általános → VPN és eszközfelügyelet**, válaszd ki a saját Apple-fiókodat, és bízz meg benne.

## Mi történik 7 nap után

Az app nem indul el, amíg nem telepíted újra. Telepítsd ugyanazzal az Apple-fiókkal a meglévő fölé, előtte ne töröld a telefonról. A Sideloadly magától is megújítja, ha bekapcsolod benne az automatikus frissítést, és a gép a lejárat körül eléri a telefont kábelen vagy wifin.

Az ingyenes fiók további korlátai: egyszerre legfeljebb 3 így telepített app lehet a telefonon, és 7 naponta legfeljebb 10 új appazonosító hozható létre. Fizetős Apple fejlesztői fiókkal az app legfeljebb 1 évig működik.

## Ha elakadsz

| Jelenség | Mit tehetsz |
| --- | --- |
| A Sideloadly nem látja a telefont | Oldd fel, és fogadd el a megbízást. Windowson ellenőrizd, hogy az iTunes és az iCloud nem a Microsoft Store-ból van-e, majd indítsd újra a gépet. |
| Nincs „Fejlesztői mód” a beállításokban | Kösd a géphez a telefont, és indítsd el a telepítést, utána nézd meg újra |
| Az app nem telepíthető a rendszerverzió miatt | iOS 26-nál régebbi rendszeren nem fut. Frissítsd az iPhone-t. |
| Az app egy hét után nem indul | Lejárt az aláírás, [telepítsd újra](#mi-történik-7-nap-után) |
| Az Xcode szerint hiányzik a Rust | Telepítsd innen: <https://rustup.rs>, majd fordíts újra |
| Az Xcode szerint foglalt az azonosító | Írd át a **Bundle Identifier** mezőt |

További kérdések: [Sideloadly GYIK](https://sideloadly.io/faq) (angolul).
