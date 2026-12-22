# Loads the environment that a terminal of the user has. An app that starts from an icon does not
# have it, and neither has a command that starts through wsl.exe. Claude Code, Node and the
# variables that configure them may only exist there.
#
# The shell is interactive because nvm and others are set up in files that only those read. It gets
# no terminal and no input, and only what is between the marks counts: startup files may print
# anything. Without an answer, the environment stays as it is.
detach=$(command -v setsid)
limit=$(command -v timeout) && limit="$limit 10"
loaded=$(
  $limit $detach "${SHELL:-/bin/sh}" -l -i -c \
    'echo; echo ": trama-begin"; sh -c "export -p"; echo ": trama-end"' </dev/null 2>/dev/null |
    sed -n '/^: trama-begin$/,/^: trama-end$/{p;/^: trama-end$/q;}'
)
case $loaded in
  *': trama-end') eval "$loaded" ;;
esac
unset detach limit loaded
