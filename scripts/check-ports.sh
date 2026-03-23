#!/bin/bash
# Check if dev ports are already in use and warn the user
# Called automatically as a predev script before `npm run dev`

VITE_PORT=5173
A2A_PORT=7860
BLOCKED=0

check_port() {
  local port=$1
  local name=$2
  local pids=$(lsof -ti :$port 2>/dev/null | sort -u | head -5)
  if [ -n "$pids" ]; then
    local pid_list=$(echo "$pids" | tr '\n' ' ')
    echo "⚠️  Port $port ($name) is in use by PID(s): $pid_list"
    for pid in $pids; do
      local cmd=$(ps -p $pid -o command= 2>/dev/null)
      if [ -n "$cmd" ]; then
        echo "   └─ $pid: ${cmd:0:80}"
      fi
    done
    echo "   To free: kill $pid_list"
    echo ""
    BLOCKED=1
  fi
}

check_port $VITE_PORT "Vite dev server"
check_port $A2A_PORT "A2A server"

if [ $BLOCKED -eq 1 ]; then
  echo "❌ Blocked by stale processes. Kill them manually, then retry."
  exit 1
fi

echo "✅ Ports $VITE_PORT and $A2A_PORT are free — starting dev server"
