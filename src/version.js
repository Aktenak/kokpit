// "v0.1.10" > "0.1.9"; tanınmayan sürüm yeni sayılmaz.
function isNewer(tag, current) {
  const [a, b] = [tag, current].map((v) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number))
  if (!a || !b) return false
  const i = a.findIndex((n, k) => n !== b[k])
  return i >= 0 && a[i] > b[i]
}

module.exports = { isNewer }
