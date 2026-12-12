#!/usr/bin/env bash
# Handschrift-Brücke auf dem Heimserver (Linux) einrichten: als Dienst, der mit dem Server startet.
# Aufruf im Ordner bruecke/:  bash installieren.sh
set -euo pipefail

ZIEL="$HOME/handschrift-bruecke"
CONF="$HOME/.config/handschrift-bruecke"
export PATH="$HOME/.local/bin:$PATH"

command -v node >/dev/null || { echo "Node.js fehlt (mind. Version 18): z. B. sudo apt install nodejs"; exit 1; }
command -v claude >/dev/null || { echo "Claude Code fehlt: curl -fsSL https://claude.ai/install.sh | bash, danach einmal 'claude' starten und mit deinem Claude-Konto anmelden"; exit 1; }

mkdir -p "$ZIEL" "$HOME/.config/systemd/user"
cp bruecke.mjs schule.mjs extra.mjs "$ZIEL/"

cat > "$HOME/.config/systemd/user/handschrift-bruecke.service" <<EOF
[Unit]
Description=Handschrift-Brücke (App → Claude Code)
After=network-online.target

[Service]
ExecStart=$(command -v node) $ZIEL/bruecke.mjs
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=CLAUDE_BIN=$(command -v claude)
WorkingDirectory=$ZIEL
Restart=on-failure

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now handschrift-bruecke
# Dienst auch ohne Anmeldung am Server laufen lassen (nach Neustart)
loginctl enable-linger "$USER" 2>/dev/null || sudo loginctl enable-linger "$USER" || true
sleep 1

echo
echo "Dienst läuft:  systemctl --user status handschrift-bruecke"
echo
if command -v tailscale >/dev/null; then
  echo "Über Tailscale freigeben (HTTPS, nur deine Geräte):"
  echo "  sudo tailscale serve --bg 8787"
  echo "Adresse für die App:  https://$(tailscale status --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).Self.DNSName.replace(/\.$/,""))}catch{console.log("<server>.<tailnet>.ts.net")}})')"
else
  echo "Tailscale fehlt: https://tailscale.com/download/linux, danach: sudo tailscale up && sudo tailscale serve --bg 8787"
fi
echo
echo "Schlüssel für die App (in den Einstellungen eintragen, geheim halten):"
cat "$CONF/schluessel"
