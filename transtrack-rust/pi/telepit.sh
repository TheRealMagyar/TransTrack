#!/bin/sh
# TransTrack telepítése vagy frissítése Raspberry Pi-n: sudo ./telepit.sh
set -eu
cd "$(dirname "$0")"

[ "$(id -u)" = 0 ] || { echo "Rendszergazdaként futtasd: sudo ./telepit.sh"; exit 1; }
command -v systemctl >/dev/null || { echo "Ehhez systemd kell, mint a Raspberry Pi OS-ben."; exit 1; }

# A telepített rendszer számít, nem a kernel: 32 bites rendszer is futhat 64 bites kernellel.
case "$(dpkg --print-architecture)" in
  arm64) program=transtrack-arm64 ;;
  armhf) program=transtrack-armhf ;;
  *) echo "Ehhez a rendszerhez nincs kész program: $(dpkg --print-architecture)"; exit 1 ;;
esac
[ -f "$program" ] || { echo "Hiányzik a $program fájl a telepítő mellől."; exit 1; }

# Új néven kerül a helyére, mert a futó program fájlját nem lehet felülírni.
install -m 755 "$program" /usr/local/bin/transtrack.uj
mv /usr/local/bin/transtrack.uj /usr/local/bin/transtrack
[ -f /etc/transtrack.env ] || install -m 644 transtrack.env /etc/transtrack.env
install -m 644 transtrack.service /etc/systemd/system/transtrack.service
systemctl daemon-reload
systemctl enable --quiet transtrack
systemctl restart transtrack

port=$(sed -n 's/^PORT=//p' /etc/transtrack.env)
port=${port:-3000}
for _ in 1 2 3 4 5 6 7 8 9 10; do
  sleep 1
  if systemctl is-active --quiet transtrack && curl -fsS -o /dev/null "http://127.0.0.1:$port/" 2>/dev/null; then
    echo "Kész, a TransTrack fut. Az otthoni hálózaton: http://$(hostname -I | cut -d' ' -f1):$port"
    exit 0
  fi
done
echo "A TransTrack nem indult el. Az utolsó üzenetei:"
journalctl -u transtrack -n 15 --no-pager
exit 1
