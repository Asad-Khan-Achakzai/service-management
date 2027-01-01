import ExpoModulesCore

public class VspIncomingOfferModule: Module {
  public func definition() -> ModuleDefinition {
    Name("VspIncomingOffer")
    Function("canUseFullScreenIntent") { true }
    Function("openFullScreenSettings") {}
    Function("stopOffer") { (_: String) in }
    Function("setApiBase") { (_: String) in }
  }
}
