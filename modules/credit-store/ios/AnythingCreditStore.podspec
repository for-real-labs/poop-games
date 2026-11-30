Pod::Spec.new do |s|
  s.name = 'AnythingCreditStore'
  s.version = '1.0.0'
  s.summary = 'StoreKit credit packs for Poop Games'
  s.homepage = 'https://github.com/for-real-labs/poop-games'
  s.license = 'MIT'
  s.author = 'For Real Labs'
  s.source = { git: s.homepage }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.dependency 'ExpoModulesCore'
  s.static_framework = true
  s.source_files = '*.swift'
end
