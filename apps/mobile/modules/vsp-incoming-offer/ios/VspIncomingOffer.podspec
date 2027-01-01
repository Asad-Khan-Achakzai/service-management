Pod::Spec.new do |s|
  s.name           = 'VspIncomingOffer'
  s.version        = '1.0.0'
  s.summary        = 'VSP incoming offer helpers'
  s.license        = 'MIT'
  s.author         = 'VSP'
  s.homepage       = 'https://localhost'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,swift}'
end
