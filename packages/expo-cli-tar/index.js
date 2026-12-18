const { extract } = require('tar')

// Expo CLI 54 awaits file extraction but passes the stream form to pipeline as its destination.
// A pipeline destination function receives the async iterable that tar 8 now takes as input.
exports.extract = (options, files) => options.file
  ? extract(options, files)
  : input => extract({ ...options, input }, files)
