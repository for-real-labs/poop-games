import ExpoModulesCore
import Foundation
import StoreKit

public final class AnythingCreditStoreModule: Module {
  private var updates: Task<Void, Never>?

  public func definition() -> ModuleDefinition {
    Name("AnythingCreditStore")
    Events("purchaseUpdated")

    OnStartObserving {
      self.updates = Task { [weak self] in
        for await result in StoreKit.Transaction.updates {
          guard !Task.isCancelled else { return }
          if let payload = Self.payload(for: result) {
            self?.sendEvent("purchaseUpdated", payload)
          }
        }
      }
    }

    OnStopObserving {
      self.updates?.cancel()
      self.updates = nil
    }

    AsyncFunction("products") { (ids: [String]) async throws -> [[String: String]] in
      try await Product.products(for: ids).filter { $0.type == .consumable }.map {
        ["id": $0.id, "displayPrice": $0.displayPrice]
      }
    }

    AsyncFunction("purchase") { (id: String, accountId: String) async throws -> [String: String]? in
      guard let account = UUID(uuidString: accountId),
            let product = try await Product.products(for: [id]).first,
            product.type == .consumable else {
        throw CreditStoreError.productUnavailable
      }
      switch try await product.purchase(options: [.appAccountToken(account)]) {
      case .success(let result):
        guard let payload = Self.payload(for: result) else { throw CreditStoreError.unverified }
        return payload
      case .pending, .userCancelled:
        return nil
      @unknown default:
        return nil
      }
    }

    AsyncFunction("unfinished") { () async -> [[String: String]] in
      var purchases: [[String: String]] = []
      for await result in StoreKit.Transaction.unfinished {
        if let payload = Self.payload(for: result) { purchases.append(payload) }
      }
      return purchases
    }

    AsyncFunction("finish") { (id: String) async -> Void in
      for await result in StoreKit.Transaction.unfinished {
        if case .verified(let transaction) = result, String(transaction.id) == id {
          await transaction.finish()
          return
        }
      }
    }
  }

  private static func payload(for result: VerificationResult<StoreKit.Transaction>) -> [String: String]? {
    guard case .verified(let transaction) = result,
          transaction.productType == .consumable,
          transaction.revocationDate == nil,
          let account = transaction.appAccountToken else { return nil }
    return [
      "id": String(transaction.id),
      "productId": transaction.productID,
      "accountId": account.uuidString.lowercased(),
      "receipt": result.jwsRepresentation
    ]
  }
}

private enum CreditStoreError: Error {
  case productUnavailable
  case unverified
}
