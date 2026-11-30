#!/usr/bin/env bash
# Publish the GitHub release for a tag live — by release ID, never by tag.
#
# Why: a build leg's electron-builder can create a draft of its own for the
# same tag (named after the bare version, "1.17.2-bcb.7", where ours is the
# tag, "v1.17.2-bcb.7") and upload its files there. That happened on
# v1.17.2-bcb.7: the Linux files ended up on a second, untagged draft, and
# `gh release edit <tag>` cannot say which of two drafts it means.
#
# So: pick OUR release (named after the tag), move any files a stray draft
# for the same tag holds onto it, delete that stray draft (it was made by
# this run's builds; never another tag's release), publish ours (not a
# pre-release), then fail the run if any installer or updater file is
# missing.
#
# Usage: publish-release.sh <tag> <owner/repo>   (needs GH_TOKEN, gh, jq, curl)
set -euo pipefail

TAG="$1"
REPO="$2"
API="https://api.github.com/repos/$REPO"
auth=(-H "Authorization: Bearer $GH_TOKEN" -H "X-GitHub-Api-Version: 2022-11-28")

releases=$(gh api "repos/$REPO/releases?per_page=100" --paginate --jq ".[] | select(.tag_name == \"$TAG\")" | jq -s '.')
count=$(jq 'length' <<<"$releases")
if [ "$count" -eq 0 ]; then
  echo "::error::No release found for $TAG"
  exit 1
fi

# Ours is the one named after the tag; failing that, a published one;
# failing that, the oldest.
main=$(jq -r --arg t "$TAG" '(map(select(.name == $t)) + map(select(.draft == false)) + sort_by(.id)) | .[0].id' <<<"$releases")
echo "Release for $TAG: id $main ($count release(s) carry this tag)"

existing=$(gh api "repos/$REPO/releases/$main/assets?per_page=100" --paginate --jq '.[].name')
tmp=$(mktemp -d)
for stray in $(jq -r --argjson m "$main" '.[] | select(.id != $m and .draft == true) | .id' <<<"$releases"); do
  echo "Stray draft $stray for $TAG: moving its files"
  while IFS=$'\t' read -r aid name; do
    [ -n "$aid" ] || continue
    if grep -qxF -- "$name" <<<"$existing"; then
      echo "  $name is already on the release"
      continue
    fi
    curl -sSfL "${auth[@]}" -H "Accept: application/octet-stream" "$API/releases/assets/$aid" -o "$tmp/$name"
    enc=$(printf %s "$name" | jq -sRr @uri)
    curl -sSf "${auth[@]}" -H "Content-Type: application/octet-stream" --data-binary @"$tmp/$name" \
      "https://uploads.github.com/repos/$REPO/releases/$main/assets?name=$enc" >/dev/null
    existing+=$'\n'"$name"
    echo "  moved $name"
  done < <(gh api "repos/$REPO/releases/$stray/assets?per_page=100" --paginate --jq '.[] | "\(.id)\t\(.name)"')
  gh api -X DELETE "repos/$REPO/releases/$stray"
  echo "  deleted stray draft $stray"
done

gh api -X PATCH "repos/$REPO/releases/$main" -F draft=false -F prerelease=false >/dev/null
echo "Published $TAG (release $main)"

names=$(gh api "repos/$REPO/releases/$main/assets?per_page=100" --paginate --jq '.[].name')
missing=0
for pat in '-universal\.dmg$' '-universal-mac\.zip$' '^CardMirror-Setup-.*\.exe$' \
  '\.dmg\.blockmap$' '-mac\.zip\.blockmap$' '\.exe\.blockmap$' \
  '^latest-mac\.yml$' '^latest\.yml$' '\.AppImage$' '\.pacman$' '^latest-linux\.yml$'; do
  if ! grep -qE -- "$pat" <<<"$names"; then
    echo "::error::$TAG is missing a file matching $pat"
    missing=1
  fi
done
exit "$missing"
