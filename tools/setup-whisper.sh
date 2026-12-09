#!/usr/bin/env bash
# Get whisper.cpp for Page Up voice typing: download the source, build it with GPU (Vulkan) support,
# download a speech model and put everything in one folder. It tells you the sizes and asks first.
#
#   tools/setup-whisper.sh                    build into ~/whisper with the model large-v3-turbo-q5_0
#   tools/setup-whisper.sh --dir <folder>     other folder
#   tools/setup-whisper.sh --model <name>     other model: base.en (small, fine on a CPU), small.en, large-v3-turbo-q5_0
#   tools/setup-whisper.sh --cpu              build without GPU support (no Vulkan needed)
#   tools/setup-whisper.sh --yes              don't ask
#
# Nothing needs sudo. Afterwards run:  ./install.sh --whisper-dir <folder>
set -euo pipefail
DIR="$HOME/whisper"; MODEL="large-v3-turbo-q5_0"; YES=0; GPU=1
REPO="https://github.com/ggml-org/whisper.cpp"
say()  { printf '==> %s\n' "$*"; }
die()  { printf 'xx  %s\n' "$*" >&2; exit 1; }
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) [ $# -ge 2 ] || die "--dir needs a folder"; DIR="$2"; shift 2 ;;
    --model) [ $# -ge 2 ] || die "--model needs a name"; MODEL="$2"; shift 2 ;;
    --cpu) GPU=0; shift ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
done
case "$MODEL" in
  tiny.en) SIZE="75 MB" ;; base.en) SIZE="142 MB" ;; small.en) SIZE="466 MB" ;;
  large-v3-turbo-q5_0) SIZE="547 MB" ;; large-v3-turbo) SIZE="1.5 GB" ;;
  *) SIZE="size unknown" ;;
esac

NEED_BUILD=1; NEED_MODEL=1
[ -x "$DIR/bin/whisper-cli" ] && [ -x "$DIR/bin/whisper-server" ] && NEED_BUILD=0
[ -f "$DIR/models/ggml-$MODEL.bin" ] && NEED_MODEL=0
if [ $NEED_BUILD = 0 ] && [ $NEED_MODEL = 0 ]; then
  say "whisper.cpp and the model $MODEL are already in $DIR. Next: ./install.sh --whisper-dir \"$DIR\""
  exit 0
fi

# ---- what is needed to build (nothing is installed by this script) ----------
MISSING=""
need() { command -v "$1" >/dev/null || MISSING="$MISSING $2"; }
need curl curl
if [ $NEED_BUILD = 1 ]; then
  need git git; need cmake cmake; need make make
  command -v c++ >/dev/null || command -v g++ >/dev/null || MISSING="$MISSING g++"
  if [ $GPU = 1 ]; then
    need glslc glslc
    [ -e /usr/include/vulkan/vulkan.h ] || MISSING="$MISSING libvulkan-dev"
  fi
fi
if [ -n "$MISSING" ]; then
  echo "These are missing:$MISSING"
  echo "  Debian/Ubuntu:  sudo apt install git cmake build-essential curl glslc libvulkan-dev"
  echo "  Fedora:         sudo dnf install git cmake gcc-c++ make curl glslc vulkan-headers vulkan-loader-devel"
  echo "Install them and run this again. (No GPU? add --cpu: then glslc and the Vulkan files are not needed.)"
  exit 1
fi

# ---- say what will happen, and ask --------------------------------------------
echo "This will, in $DIR:"
if [ $NEED_BUILD = 1 ]; then
  echo "  - download the whisper.cpp source code from $REPO (newest version only, some tens of MB)"
  echo "  - build whisper-cli and whisper-server $([ $GPU = 1 ] && echo 'with GPU (Vulkan) support' || echo 'for the CPU only')"
  echo "    (5-15 minutes, about 1 GB of disk while building, up to about 2 GB of RAM)"
fi
[ $NEED_MODEL = 1 ] && echo "  - download the speech model $MODEL from huggingface.co: $SIZE"
FREE_MB=$(free -m | awk 'NR==2 {print $7}')
[ "${FREE_MB:-9999}" -lt 2000 ] && echo "  Note: only $FREE_MB MB of RAM is free right now. Close some apps first if the build gets slow."
if [ $YES = 0 ]; then
  [ -t 0 ] || die "Not started: run it in a terminal to answer the question, or add --yes"
  read -rp "Download and build now? [y/N] " answer
  case "$answer" in y|Y|yes|Yes) ;; *) echo "Nothing was downloaded."; exit 0 ;; esac
fi

mkdir -p "$DIR/bin" "$DIR/models"
SRC="$DIR/src"
if [ ! -d "$SRC/.git" ]; then
  git clone --depth 1 "$REPO" "$SRC"
fi
if [ $NEED_BUILD = 1 ]; then
  JOBS=$(nproc); [ "$JOBS" -gt 4 ] && JOBS=4          # more jobs need more RAM
  VULKAN=OFF; [ $GPU = 1 ] && VULKAN=ON
  cmake -S "$SRC" -B "$SRC/build" -DCMAKE_BUILD_TYPE=Release -DGGML_VULKAN="$VULKAN"
  cmake --build "$SRC/build" --target whisper-cli whisper-server -j"$JOBS"
  cp "$SRC/build/bin/whisper-cli" "$SRC/build/bin/whisper-server" "$DIR/bin/"
  # the shared libraries the two programs need (their place differs between whisper.cpp versions)
  find "$SRC/build" -name '*.so*' -exec cp -a {} "$DIR/bin/" \;
  say "Built: $DIR/bin/whisper-cli and whisper-server"
fi
if [ $NEED_MODEL = 1 ]; then
  sh "$SRC/models/download-ggml-model.sh" "$MODEL" "$DIR/models"
  [ -f "$DIR/models/ggml-$MODEL.bin" ] || die "The model was not downloaded (unknown name '$MODEL'?)"
  say "Model: $DIR/models/ggml-$MODEL.bin"
fi
say "Done. The source and build files in $SRC are no longer needed (delete that folder to free the space)."
say "Next: ./install.sh --whisper-dir \"$DIR\"   then check with: ./install.sh --check"
