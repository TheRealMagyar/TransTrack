# TransTrack Raspberry Pi-n

A szerver egy Raspberry Pi 4-en is elfut: kb. 60 MB memóriát használ, és keveset számol. Raspberry Pi OS kell hozzá (64 vagy 32 bites, Buster vagy újabb).

## Telepítés

1. Másold a kész csomagot a Pi-re, és lépj be rá. A `pi` helyére a saját felhasználóneved, a `raspberrypi.local` helyére a Pi neve vagy címe kerül:

   ```sh
   scp transtrack-pi.tar.gz pi@raspberrypi.local:
   ssh pi@raspberrypi.local
   ```

2. A Pi-n csomagold ki, és indítsd a telepítőt:

   ```sh
   tar xzf transtrack-pi.tar.gz
   sudo ./transtrack-pi/telepit.sh
   ```

A telepítő a végén kiírja a címet, amelyen az otthoni hálózatról eléred. A TransTrack ezután a Pi-vel együtt indul, és ha leállna, 5 másodperc múlva újraindul. **Frissítés:** ugyanez az új csomaggal. A beállításaid megmaradnak.

| Mit szeretnél | Parancs a Pi-n |
| --- | --- |
| Fut-e | `systemctl status transtrack` |
| Üzenetei | `journalctl -u transtrack -n 50` |
| Beállítások | `sudo nano /etc/transtrack.env`, majd `sudo systemctl restart transtrack` |
| Leállítás végleg | `sudo systemctl disable --now transtrack` |

## Elérés az internetről

A [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/) a routeren nyitott port nélkül teszi elérhetővé, és HTTPS-t is ad. Kell hozzá egy domain, amely a Cloudflare-fiókodban már **Active**.

1. A [Cloudflare felületén](https://dash.cloudflare.com) **Networking > Tunnels > Create Tunnel**. Név: `transtrack`.
2. A **Setup Environment** résznél válaszd a Debiant és a Pi rendszerét (64 bitesnél arm64), majd futtasd a Pi-n a kiírt parancsokat. A bennük lévő token titkos, ne oszd meg.
3. Ha a tunnel **Healthy**: **Routes > Add route > Published application**. Hostname: a domained, Service URL: `http://localhost:3000`.

Ettől kezdve bárki eléri az oldalt. Ha az otthoni hálózatról nem kell közvetlenül, az `/etc/transtrack.env` fájlban állítsd be, hogy `HOST=127.0.0.1`.

- A `cloudflared tunnel --url` paranccsal kapott ideiglenes cím nem jó hozzá, mert [nem viszi át az élő frissítést](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).
- Egy nyitott oldal kb. 130 kbit/s feltöltést használ, megnyitáskor pedig egyszer kb. 1,5 MB-ot.
- Nyilvános oldalhoz előbb kérj hozzáférést a MÁV-tól: https://nap.mavcsoport.hu/igenybejelento.php

## A csomag elkészítése

Pi nélkül is lefordítható, a [cargo-zigbuild](https://github.com/rust-cross/cargo-zigbuild) segítségével: `./csomag.sh`
