#!/bin/sh
# Netlify "ignore" command for deploy previews. Exit 0 skips the build, exit 1 runs it.
#
# Pull requests skip their preview by default: most PRs (docs, workers/, convex/) do not
# change the site, and every preview spends Netlify build minutes. To get a preview,
# put [preview] in the PR's latest commit message, e.g.
#   git commit --allow-empty -m "[preview]" && git push
#
# Production and branch deploys never run this: it is set only for deploy-preview.
if git log -1 --format=%B "${COMMIT_REF:-HEAD}" | grep -qiF '[preview]'; then
    echo "[preview] found in the latest commit message: building the deploy preview."
    exit 1
fi
echo "No [preview] in the latest commit message: skipping the deploy preview."
exit 0
