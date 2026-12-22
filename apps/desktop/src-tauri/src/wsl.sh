# Runs after login.sh, inside WSL: sh -c <script> sh <folder> <engine> <plugin>
# The last two are paths of Windows. engine.rs knows the exit codes 41 and 42.
#
# wsl.exe only warns when the folder does not exist, and goes on in another one.
cd -- "$1" || exit
engine=$(wslpath -u "$2") && plugin=$(wslpath -u "$3") || exit
# The Node of Windows is called node.exe, so it is not found here.
command -v node >/dev/null || exit 41
node -e 'const [a, b] = process.versions.node.split(".").map(Number);
  if (a < 22 || (a === 22 && b < 13)) { console.error(process.version); process.exit(42); }' || exit
exec node "$engine" --plugin "$plugin"
