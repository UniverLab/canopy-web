#!/usr/bin/env bash
# F-11: every external action must be pinned to a full commit SHA, and every
# workflow must declare a permissions block. Fails naming file and line.
set -u
fail=0
for f in .github/workflows/*.yml; do
  n=0
  while IFS= read -r line; do
    n=$((n + 1))
    case "$line" in
      *uses:*)
        case "$line" in
          *'./.github/'*) continue ;;
        esac
        ref=${line##*@}
        ref=${ref%%[#[:space:]]*}
        case "$ref" in
          ????????????????????????????????????????)
            case "$ref" in
              *[!0-9a-f]*) echo "$f:$n: external action not pinned to a 40-hex SHA: $line"; fail=1 ;;
            esac
            ;;
          *) echo "$f:$n: external action not pinned to a 40-hex SHA: $line"; fail=1 ;;
        esac
        ;;
    esac
  done < "$f"
  grep -q 'permissions:' "$f" || { echo "$f: no permissions: key"; fail=1; }
done
exit $fail
