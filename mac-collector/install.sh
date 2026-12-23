#!/usr/bin/env bash
# Set up (or remove) the Workday collector on this Mac.
#
#   mac-collector/install.sh            run four times a day in the background
#   mac-collector/install.sh --remove   stop it and delete everything it made
#
# It works from its own copy of the public repo, never from the folder you
# develop in, and always runs the version that is on main. Needs git, uv, and gh
# signed in with access to the repo.
set -euo pipefail

REPO="${NIGHTJAR_REPO:-skptre/nightjar}"
LABEL="com.nightjar.workday-collector"
HOME_DIR="$HOME/Library/Application Support/Nightjar Collector"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME_DIR/collector.log"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if [ "${1:-}" = "--remove" ]; then
  rm -f "$PLIST"
  rm -rf "$HOME_DIR"
  echo "Removed."
  exit 0
fi

for tool in git uv gh; do
  command -v "$tool" >/dev/null || { echo "Install $tool first." >&2; exit 1; }
done
gh auth status >/dev/null 2>&1 || { echo "Run: gh auth login" >&2; exit 1; }

mkdir -p "$HOME_DIR" "$(dirname "$PLIST")"
[ -d "$HOME_DIR/repo/.git" ] || git clone --quiet --depth 1 "https://github.com/$REPO.git" "$HOME_DIR/repo"

cat > "$HOME_DIR/start.sh" <<'START'
#!/usr/bin/env bash
# Update this private copy to main, then collect. Written by mac-collector/install.sh.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
if [ "$(stat -f %z "$here/collector.log" 2>/dev/null || echo 0)" -gt 2000000 ]; then
  : > "$here/collector.log"
fi
cd "$here/repo"
/usr/bin/git fetch --quiet --depth 1 origin main && /usr/bin/git reset --quiet --hard origin/main \
  || echo "could not update, using the copy on this Mac"
if [ ! -f mac-collector/run.sh ]; then
  echo "$(date '+%Y-%m-%d %H:%M:%S') the collector is not on main yet, nothing to do"
  exit 0
fi
# Stay awake only until this run is finished.
exec /usr/bin/caffeinate -i /bin/bash mac-collector/run.sh "$@"
START
chmod +x "$HOME_DIR/start.sh"

# Fixed times, not an interval: macOS runs a missed one as soon as the Mac wakes.
times=""
for hour in 9 13 17 21; do
  times+="<dict><key>Hour</key><integer>$hour</integer><key>Minute</key><integer>25</integer></dict>"
done
cat > "$PLIST" <<PLIST_END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$HOME_DIR/start.sh</string></array>
  <key>StartCalendarInterval</key><array>$times</array>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PLIST_END
plutil -lint -s "$PLIST"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed. It runs at 9:25, 13:25, 17:25 and 21:25, or on waking if the Mac was asleep."
echo "Run it now:  launchctl kickstart gui/$(id -u)/$LABEL"
echo "See the log: tail -20 \"$LOG\""
