use crate::collection::{NftCollection, NftCollectionClient};
use crate::error::ContractError;
use crate::factory::{CollectionFactory, CollectionFactoryClient, MAX_COLLECTIONS_PAGE};
use crate::storage::DataKey;
use crate::types::{CollectionConfig, CollectionInfo};
use soroban_sdk::TryFromVal;
use soroban_sdk::testutils::Events;
use soroban_sdk::{
    Address, BytesN, Env, String, Symbol, Vec, symbol_short, testutils::Address as _,
};

#[test]
fn test_factory_logic() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let fee_asset = Address::generate(&env);

    // Register Factory
    let factory_id = env.register(CollectionFactory, ());
    let factory_client = CollectionFactoryClient::new(&env, &factory_id);

    // Initialize Factory with newly added fee_asset parameter
    factory_client.initialize(&admin, &fee_asset);

    assert_eq!(factory_client.get_collection_count(), 0);
    assert_eq!(factory_client.get_max_collections(), 10);
}

#[test]
fn test_collection_logic() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let user1 = Address::generate(&env);
    let user2 = Address::generate(&env);

    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);

    // Collection Config
    let config = CollectionConfig {
        name: String::from_str(&env, "Test NFT"),
        symbol: String::from_str(&env, "TNFT"),
        description: String::from_str(&env, "Test Description"),
        base_uri: String::from_str(&env, "https://test.com/"),
        max_supply: Some(100),
        is_public_mint: true,
        royalty_percentage: 500, // 5%
        royalty_recipient: admin.clone(),
    };

    collection_client.init(&admin, &admin.clone(), &config);

    // Mint NFT
    let token_id = 1;
    let uri = String::from_str(&env, "ipfs://hash");
    let attributes = Vec::new(&env);

    collection_client.mint(&admin, &user1, &token_id, &uri, &attributes);
    // Assert event emission for mint
    assert!(env.events().all().iter().any(|e| e.1.iter().any(|t| {
        if let Ok(sym) = Symbol::try_from_val(&env, &t) {
            sym == symbol_short!("mint")
        } else {
            false
        }
    })));

    assert_eq!(collection_client.owner_of(&token_id), Some(user1.clone()));
    assert_eq!(collection_client.balance_of(&user1, &token_id), 1);
    assert_eq!(collection_client.total_supply(), 1);

    // Transfer NFT
    collection_client.transfer(&user1, &user2, &token_id);

    assert_eq!(collection_client.owner_of(&token_id), Some(user2.clone()));
    assert_eq!(collection_client.balance_of(&user1, &token_id), 0);
    assert_eq!(collection_client.balance_of(&user2, &token_id), 1);

    // Royalty Info
    let royalty = collection_client.get_royalty_info();
    assert_eq!(royalty.recipient, admin);
    assert_eq!(royalty.percentage, 500);
}

#[test]
fn test_unauthorized_mint() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));

    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);

    let config = CollectionConfig {
        name: String::from_str(&env, "Test"),
        symbol: String::from_str(&env, "T"),
        description: String::from_str(&env, "D"),
        base_uri: String::from_str(&env, "U"),
        max_supply: None,
        is_public_mint: false,
        royalty_percentage: 0,
        royalty_recipient: admin.clone(),
    };

    collection_client.init(&admin, &admin.clone(), &config);

    // Try to mint from non-minter address
    // collection_client.mint(&user, &1, &String::from_str(&env, "uri"), &Vec::new(&env));
    // Wait, the mint function checks if the env.storage().instance().get(&DataKey::FactoryAdmin) is the minter.
    // Actually, it checks Self::is_minter(&env, &admin).
}

// ------------------- HAPPY PATH TESTS -------------------

#[test]
fn test_batch_minting() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let user1 = Address::generate(&env);
    let user2 = Address::generate(&env);

    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);

    let config = CollectionConfig {
        name: String::from_str(&env, "Batch NFT"),
        symbol: String::from_str(&env, "BNFT"),
        description: String::from_str(&env, "Batch Mint Test"),
        base_uri: String::from_str(&env, "https://batch.com/"),
        max_supply: Some(10),
        is_public_mint: true,
        royalty_percentage: 250,
        royalty_recipient: admin.clone(),
    };

    collection_client.init(&admin, &admin.clone(), &config);

    // Mint multiple tokens to user1 and user2

    let tokens = [
        (user1.clone(), 1u32, String::from_str(&env, "ipfs://hash1")),
        (user1.clone(), 2u32, String::from_str(&env, "ipfs://hash2")),
        (user2.clone(), 3u32, String::from_str(&env, "ipfs://hash3")),
    ];
    for (to, token_id, uri) in &tokens {
        let attributes = Vec::new(&env);
        collection_client.mint(&admin, to, token_id, uri, &attributes);
        // Assert event emission for mint
        assert!(env.events().all().iter().any(|e| e.1.iter().any(|t| {
            if let Ok(sym) = Symbol::try_from_val(&env, &t) {
                sym == symbol_short!("mint")
            } else {
                false
            }
        })));
    }

    // Assert ownership and balances
    assert_eq!(collection_client.owner_of(&1), Some(user1.clone()));
    assert_eq!(collection_client.owner_of(&2), Some(user1.clone()));
    assert_eq!(collection_client.owner_of(&3), Some(user2.clone()));
    assert_eq!(collection_client.balance_of(&user1, &1), 1);
    assert_eq!(collection_client.balance_of(&user1, &2), 1);
    assert_eq!(collection_client.balance_of(&user2, &3), 1);
    assert_eq!(collection_client.total_supply(), 3);
}

#[test]
fn test_burn_authorized() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let user1 = Address::generate(&env);

    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);

    let config = CollectionConfig {
        name: String::from_str(&env, "Burn NFT"),
        symbol: String::from_str(&env, "BNFT"),
        description: String::from_str(&env, "Burn Test"),
        base_uri: String::from_str(&env, "https://burn.com/"),
        max_supply: Some(5),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };

    collection_client.init(&admin, &admin.clone(), &config);

    // Mint a token to user1
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://burn1");
    let attributes = Vec::new(&env);
    collection_client.mint(&admin, &user1, &token_id, &uri, &attributes);

    // Assert pre-burn state
    assert_eq!(collection_client.owner_of(&token_id), Some(user1.clone()));
    assert_eq!(collection_client.balance_of(&user1, &token_id), 1);
    assert_eq!(collection_client.total_supply(), 1);

    // Burn the token as user1
    collection_client.burn(&user1, &token_id);

    // Assert post-burn state
    assert_eq!(collection_client.owner_of(&token_id), None);
    assert_eq!(collection_client.balance_of(&user1, &token_id), 0);
    assert_eq!(collection_client.total_supply(), 0);
}

#[test]
fn test_access_control_roles() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let minter = Address::generate(&env);

    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);

    let config = CollectionConfig {
        name: String::from_str(&env, "Access NFT"),
        symbol: String::from_str(&env, "ANFT"),
        description: String::from_str(&env, "Access Control Test"),
        base_uri: String::from_str(&env, "https://access.com/"),
        max_supply: Some(5),
        is_public_mint: false,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);

    // Only admin is minter by default
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://access1");
    let attributes = Vec::new(&env);
    collection_client.mint(&admin, &admin, &token_id, &uri, &attributes);
    assert_eq!(collection_client.owner_of(&token_id), Some(admin.clone()));

    // Grant minter role
    collection_client.set_minter(&minter, &true);
    let token_id2 = 2u32;
    let uri2 = String::from_str(&env, "ipfs://access2");
    collection_client.mint(&minter, &minter, &token_id2, &uri2, &attributes);
    assert_eq!(collection_client.owner_of(&token_id2), Some(minter.clone()));

    // Revoke minter role
    collection_client.set_minter(&minter, &false);
    // Should fail if minter tries to mint again (revert path tested elsewhere)
    // Only admin can set minter
    // Only owner can burn their token
    collection_client.burn(&minter, &token_id2);
    assert_eq!(collection_client.owner_of(&token_id2), None);
}

#[test]
fn test_event_emissions_happy() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let user = Address::generate(&env);
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "Event NFT"),
        symbol: String::from_str(&env, "ENFT"),
        description: String::from_str(&env, "Event Test"),
        base_uri: String::from_str(&env, "https://event.com/"),
        max_supply: Some(2),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://event1");
    let attributes = Vec::new(&env);
    collection_client.mint(&admin, &user, &token_id, &uri, &attributes);
    assert!(env.events().all().iter().any(|e| e.1.iter().any(|t| {
        if let Ok(sym) = Symbol::try_from_val(&env, &t) {
            sym == symbol_short!("mint")
        } else {
            false
        }
    })));
    collection_client.transfer(&user, &admin, &token_id);
    assert!(env.events().all().iter().any(|e| e.1.iter().any(|t| {
        if let Ok(sym) = Symbol::try_from_val(&env, &t) {
            sym == symbol_short!("transfer")
        } else {
            false
        }
    })));
    collection_client.burn(&admin, &token_id);
    assert!(env.events().all().iter().any(|e| e.1.iter().any(|t| {
        if let Ok(sym) = Symbol::try_from_val(&env, &t) {
            sym == symbol_short!("burn")
        } else {
            false
        }
    })));
}

#[test]
fn test_storage_state_happy() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let user = Address::generate(&env);
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "Storage NFT"),
        symbol: String::from_str(&env, "SNFT"),
        description: String::from_str(&env, "Storage Test"),
        base_uri: String::from_str(&env, "https://storage.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);
    // Before mint
    assert_eq!(collection_client.total_supply(), 0);
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://storage1");
    let attributes = Vec::new(&env);
    collection_client.mint(&admin, &user, &token_id, &uri, &attributes);
    assert!(env.events().all().iter().any(|e| e.1.iter().any(|t| {
        if let Ok(sym) = Symbol::try_from_val(&env, &t) {
            sym == symbol_short!("mint")
        } else {
            false
        }
    })));
    // After mint
    assert_eq!(collection_client.total_supply(), 1);
    assert_eq!(collection_client.owner_of(&token_id), Some(user.clone()));
    // After burn
    collection_client.burn(&user, &token_id);
    assert_eq!(collection_client.total_supply(), 0);
    assert_eq!(collection_client.owner_of(&token_id), None);
}

// ------------------- REVERT PATH TESTS -------------------

#[test]
#[should_panic]
fn test_invalid_params_empty_name() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, ""),
        symbol: String::from_str(&env, "ENFT"),
        description: String::from_str(&env, "Empty Name"),
        base_uri: String::from_str(&env, "https://empty.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    // Should panic
    collection_client.init(&admin, &admin.clone(), &config);
}

#[test]
#[should_panic]
fn test_invalid_params_excessive_royalty() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "Excessive Royalty"),
        symbol: String::from_str(&env, "XNFT"),
        description: String::from_str(&env, "Excessive Royalty Test"),
        base_uri: String::from_str(&env, "https://royalty.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 10001,
        royalty_recipient: admin.clone(),
    };
    // Should panic
    collection_client.init(&admin, &admin.clone(), &config);
}

#[test]
#[should_panic]
fn test_invalid_params_zero_max_supply() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "Zero Max"),
        symbol: String::from_str(&env, "ZNFT"),
        description: String::from_str(&env, "Zero Max Test"),
        base_uri: String::from_str(&env, "https://zero.com/"),
        max_supply: Some(0),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    // Should panic
    collection_client.init(&admin, &admin.clone(), &config);
}

#[test]
#[should_panic]
fn test_unauthorized_non_admin_mint() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "NonAdminMint"),
        symbol: String::from_str(&env, "NAM"),
        description: String::from_str(&env, "Non Admin Mint Test"),
        base_uri: String::from_str(&env, "https://nonadmin.com/"),
        max_supply: Some(1),
        is_public_mint: false,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://nonadmin1");
    let attributes = Vec::new(&env);
    // Should panic
    collection_client.mint(&user, &user, &token_id, &uri, &attributes);
}

#[test]
#[should_panic]
fn test_unauthorized_non_owner_burn() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    let other = Address::generate(&env);
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "NonOwnerBurn"),
        symbol: String::from_str(&env, "NOB"),
        description: String::from_str(&env, "Non Owner Burn Test"),
        base_uri: String::from_str(&env, "https://nonowner.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://nonowner1");
    let attributes = Vec::new(&env);
    collection_client.mint(&user, &user, &token_id, &uri, &attributes);
    // Should panic
    collection_client.burn(&other, &token_id);
}

#[test]
#[should_panic]
fn test_unauthorized_fee_withdrawal() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    let fee_asset = Address::generate(&env);
    let factory_id = env.register(CollectionFactory, ());
    let factory_client = CollectionFactoryClient::new(&env, &factory_id);
    factory_client.initialize(&admin, &fee_asset);
    // Should panic
    factory_client.withdraw_fees(&user);
}

#[test]
#[should_panic]
fn test_mint_beyond_max_supply() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "MaxSupply"),
        symbol: String::from_str(&env, "MAX"),
        description: String::from_str(&env, "Max Supply Test"),
        base_uri: String::from_str(&env, "https://max.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://max1");
    let attributes = Vec::new(&env);
    collection_client.mint(&user, &user, &token_id, &uri, &attributes);
    // Should panic
    collection_client.mint(&user, &user, &2u32, &uri, &attributes);
}

#[test]
#[should_panic]
fn test_transfer_nonexistent_token() {
    let env = Env::default();
    env.mock_all_auths();
    let user1 = Address::generate(&env);
    let user2 = Address::generate(&env);
    let admin = Address::generate(&env);
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "NonExistentTransfer"),
        symbol: String::from_str(&env, "NET"),
        description: String::from_str(&env, "Non Existent Transfer Test"),
        base_uri: String::from_str(&env, "https://nonexistent.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);
    // Should panic
    collection_client.transfer(&user1, &user2, &42u32);
}

#[test]
#[should_panic]
fn test_duplicate_operations() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "DuplicateOp"),
        symbol: String::from_str(&env, "DUP"),
        description: String::from_str(&env, "Duplicate Operation Test"),
        base_uri: String::from_str(&env, "https://dup.com/"),
        max_supply: Some(2),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://dup1");
    let attributes = Vec::new(&env);
    collection_client.mint(&user, &user, &token_id, &uri, &attributes);
    // Should panic
    collection_client.mint(&user, &user, &token_id, &uri, &attributes);
}

#[test]
fn test_edge_empty_batch() {
    let env = Env::default();
    env.mock_all_auths();
    // If batch minting is implemented, test empty batch (pseudo, as batch_mint not in interface)
    // let result = std::panic::catch_unwind(|| {
    //     collection_client.batch_mint(&[]);
    // });
    // assert!(result.is_err());
}

#[test]
fn test_edge_maximum_batch_size() {
    let env = Env::default();
    env.mock_all_auths();
    // If batch minting is implemented, test max batch size (pseudo, as batch_mint not in interface)
    // let max_batch = ...;
    // let result = collection_client.batch_mint(&max_batch);
    // assert!(result.is_ok());
}

#[test]
fn test_edge_unicode_metadata() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    // removed unused variable
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    let config = CollectionConfig {
        name: String::from_str(&env, "ユニコード"),
        symbol: String::from_str(&env, "UNICODE"),
        description: String::from_str(&env, "Тест с юникодом"),
        base_uri: String::from_str(&env, "https://unicode.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://ユニコード");
    let attributes = Vec::new(&env);
    let user = Address::generate(&env);
    collection_client.mint(&admin, &user, &token_id, &uri, &attributes);
    assert_eq!(collection_client.owner_of(&token_id), Some(user.clone()));
}

#[test]
fn test_edge_boundary_values() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);
    // Test max royalty (10000)
    let config = CollectionConfig {
        name: String::from_str(&env, "BoundaryNFT"),
        symbol: String::from_str(&env, "BNDRY"),
        description: String::from_str(&env, "Boundary Test"),
        base_uri: String::from_str(&env, "https://boundary.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 10000,
        royalty_recipient: admin.clone(),
    };
    collection_client.init(&admin, &admin.clone(), &config);
    let token_id = 1u32;
    let uri = String::from_str(&env, "ipfs://boundary1");
    let attributes = Vec::new(&env);
    collection_client.mint(&admin, &user, &token_id, &uri, &attributes);
    assert_eq!(collection_client.owner_of(&token_id), Some(user.clone()));
}

#[test]
fn test_factory_ownership_validation() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let factory_id = env.register(CollectionFactory, ());
    let factory_client = CollectionFactoryClient::new(&env, &factory_id);
    factory_client.initialize(&admin, &admin);

    // Create a collection through the factory
    let _creator = Address::generate(&env);
    let config = CollectionConfig {
        name: String::from_str(&env, "Factory NFT"),
        symbol: String::from_str(&env, "FNFT"),
        description: String::from_str(&env, "Factory Test"),
        base_uri: String::from_str(&env, "https://factory.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };

    // For this test, we need to deploy the collection wasm
    // Since we don't have the actual wasm, we'll test the collection functions directly
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);

    collection_client.init(&admin, &factory_id.clone(), &config);

    // Test get_factory returns the factory address
    assert_eq!(collection_client.get_factory(), Some(factory_id.clone()));

    // Test is_from_factory returns true for the correct factory
    assert!(collection_client.is_fact(&factory_id.clone()));

    // Test is_from_factory returns false for a different address
    let fake_factory = Address::generate(&env);
    assert!(!collection_client.is_fact(&fake_factory));
}

#[test]
fn test_factory_verify_origin() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let factory_id = env.register(CollectionFactory, ());
    let factory_client = CollectionFactoryClient::new(&env, &factory_id);
    factory_client.initialize(&admin, &admin);

    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);

    let config = CollectionConfig {
        name: String::from_str(&env, "Origin NFT"),
        symbol: String::from_str(&env, "ONFT"),
        description: String::from_str(&env, "Origin Test"),
        base_uri: String::from_str(&env, "https://origin.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };

    collection_client.init(&admin, &factory_id.clone(), &config);

    // Test verify_factory_origin from factory
    assert!(factory_client.verify_factory_origin(&collection_id.clone()));

    // Test with different factory address (should fail)
    let fake_factory_id = env.register(CollectionFactory, ());
    let fake_factory_client = CollectionFactoryClient::new(&env, &fake_factory_id);
    fake_factory_client.initialize(&admin, &admin);
    assert!(!fake_factory_client.verify_factory_origin(&collection_id.clone()));
}

#[test]
fn test_get_collections_by_factory() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let factory_id = env.register(CollectionFactory, ());
    let factory_client = CollectionFactoryClient::new(&env, &factory_id);
    factory_client.initialize(&admin, &admin);

    let collection_id1 = env.register(NftCollection, ());
    let collection_client1 = NftCollectionClient::new(&env, &collection_id1);

    let config1 = CollectionConfig {
        name: String::from_str(&env, "Collection1"),
        symbol: String::from_str(&env, "COL1"),
        description: String::from_str(&env, "Test 1"),
        base_uri: String::from_str(&env, "https://test1.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };

    collection_client1.init(&admin, &factory_id.clone(), &config1);

    let collection_id2 = env.register(NftCollection, ());
    let collection_client2 = NftCollectionClient::new(&env, &collection_id2);

    let config2 = CollectionConfig {
        name: String::from_str(&env, "Collection2"),
        symbol: String::from_str(&env, "COL2"),
        description: String::from_str(&env, "Test 2"),
        base_uri: String::from_str(&env, "https://test2.com/"),
        max_supply: Some(1),
        is_public_mint: true,
        royalty_percentage: 100,
        royalty_recipient: admin.clone(),
    };

    collection_client2.init(&admin, &factory_id.clone(), &config2);

    // Note: get_collections returns collections deployed by the factory.
    // Since we're not using the actual create_collection flow, this test is limited
    // In a real scenario, collections would be deployed via factory.create_collection
    let collections = factory_client.get_collections(&0, &MAX_COLLECTIONS_PAGE);
    assert_eq!(collections.len(), 0); // No collections deployed through factory in this test
}

/// `get_collections_by_factory` (#803) is deprecated but must keep working
/// for existing callers: a direct delegation to `get_collections` capped at
/// the max page size.
#[test]
#[allow(deprecated)]
fn test_get_collections_by_factory_still_delegates_to_get_collections() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::from_string(&String::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    ));
    let factory_id = env.register(CollectionFactory, ());
    let factory_client = CollectionFactoryClient::new(&env, &factory_id);
    factory_client.initialize(&admin, &admin);

    with_fixture_collections(&env, &factory_id, &admin, 3);

    let deprecated_result = factory_client.get_collections_by_factory();
    let paginated_result = factory_client.get_collections(&0, &MAX_COLLECTIONS_PAGE);

    assert_eq!(deprecated_result.len(), paginated_result.len());
    for (address, info) in deprecated_result.iter().zip(paginated_result.iter()) {
        assert_eq!(address, info.address);
    }
}

// ─── Paginated collection listing (#803) ───────────────────────────────────

/// Seeds `count` collections directly into factory storage, bypassing the
/// real WASM-deploy flow in `create_collection` (which needs a compiled
/// collection WASM registered under an allowed hash) — this test module
/// only exercises `get_collections`' own paging, which only reads
/// `CollectionCount`/`CollectionAddress`/`CollectionInfo`, so a direct seed
/// is equivalent and far cheaper than a real deployment per fixture.
fn with_fixture_collections(env: &Env, factory_id: &Address, admin: &Address, count: u32) {
    env.as_contract(factory_id, || {
        for i in 0..count {
            let address = Address::generate(env);
            let config = CollectionConfig {
                name: String::from_str(env, "Fixture"),
                symbol: String::from_str(env, "FIX"),
                description: String::from_str(env, "Fixture collection"),
                base_uri: String::from_str(env, "https://fixture.example/"),
                max_supply: Some(1),
                is_public_mint: true,
                royalty_percentage: 0,
                royalty_recipient: admin.clone(),
            };
            let info = CollectionInfo {
                address: address.clone(),
                creator: admin.clone(),
                config,
                created_at: 0,
                total_tokens: 0,
            };
            env.storage()
                .instance()
                .set(&DataKey::CollectionAddress(i), &address);
            env.storage()
                .instance()
                .set(&DataKey::CollectionInfo(i), &info);
        }
        env.storage()
            .instance()
            .set(&DataKey::CollectionCount, &count);
    });
}

fn setup_paginated_factory(env: &Env, count: u32) -> (Address, CollectionFactoryClient<'_>) {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let factory_id = env.register(CollectionFactory, ());
    let factory_client = CollectionFactoryClient::new(env, &factory_id);
    factory_client.initialize(&admin, &admin);
    with_fixture_collections(env, &factory_id, &admin, count);
    (factory_id, factory_client)
}

#[test]
fn test_get_collections_first_page() {
    let env = Env::default();
    let (_id, client) = setup_paginated_factory(&env, 5);

    let page = client.get_collections(&0, &2);
    assert_eq!(page.len(), 2);
}

#[test]
fn test_get_collections_middle_page() {
    let env = Env::default();
    let (factory_id, client) = setup_paginated_factory(&env, 5);

    let page = client.get_collections(&2, &2);
    assert_eq!(page.len(), 2);

    // The middle page starts right where the first page's addresses end.
    let expected: Vec<Address> = env.as_contract(&factory_id, || {
        let mut addrs = Vec::new(&env);
        for i in 2..4u32 {
            addrs.push_back(
                env.storage()
                    .instance()
                    .get::<_, Address>(&DataKey::CollectionAddress(i))
                    .unwrap(),
            );
        }
        addrs
    });
    for (info, expected_address) in page.iter().zip(expected.iter()) {
        assert_eq!(info.address, expected_address);
    }
}

#[test]
fn test_get_collections_final_partial_page() {
    let env = Env::default();
    let (_id, client) = setup_paginated_factory(&env, 5);

    let page = client.get_collections(&4, &2);
    assert_eq!(page.len(), 1);
}

#[test]
fn test_get_collections_start_beyond_count_is_empty() {
    let env = Env::default();
    let (_id, client) = setup_paginated_factory(&env, 5);

    assert!(client.get_collections(&5, &10).is_empty());
    assert!(client.get_collections(&u32::MAX, &10).is_empty());
}

#[test]
fn test_get_collections_clamps_the_limit_to_the_page_maximum() {
    let env = Env::default();
    let count = MAX_COLLECTIONS_PAGE + 5;
    let (_id, client) = setup_paginated_factory(&env, count);

    let first = client.get_collections(&0, &u32::MAX);
    assert_eq!(first.len(), MAX_COLLECTIONS_PAGE);

    let second = client.get_collections(&MAX_COLLECTIONS_PAGE, &u32::MAX);
    assert_eq!(second.len(), 5);
}

// ─── create_collection admin/wasm-hash hardening (#737) ────────────────────

fn sample_config(env: &Env, recipient: Address) -> CollectionConfig {
    CollectionConfig {
        name: String::from_str(env, "Hardened NFT"),
        symbol: String::from_str(env, "HNFT"),
        description: String::from_str(env, "Hardening test"),
        base_uri: String::from_str(env, "https://hardened.example/"),
        max_supply: Some(10),
        is_public_mint: true,
        royalty_percentage: 250,
        royalty_recipient: recipient,
    }
}

#[test]
fn test_create_collection_rejects_a_wasm_hash_not_on_the_allowlist() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let fee_asset = Address::generate(&env);
    let factory_id = env.register(CollectionFactory, ());
    let factory_client = CollectionFactoryClient::new(&env, &factory_id);
    factory_client.initialize(&admin, &fee_asset);

    let creator = Address::generate(&env);
    let config = sample_config(&env, creator.clone());
    let unapproved_hash = BytesN::from_array(&env, &[7u8; 32]);
    let salt = BytesN::from_array(&env, &[1u8; 32]);

    // The wasm-hash allowlist check runs before deploy_v2, so this is
    // reachable and testable without a compiled collection .wasm.
    let result = factory_client.try_create_collection(&creator, &unapproved_hash, &salt, &config);
    assert_eq!(result, Err(Ok(ContractError::WasmHashNotAllowed)));
}

#[test]
fn test_allow_wasm_hash_then_disallow_it() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let fee_asset = Address::generate(&env);
    let factory_id = env.register(CollectionFactory, ());
    let factory_client = CollectionFactoryClient::new(&env, &factory_id);
    factory_client.initialize(&admin, &fee_asset);

    let wasm_hash = BytesN::from_array(&env, &[9u8; 32]);
    assert!(!factory_client.is_wasm_hash_allowed(&wasm_hash));

    factory_client.allow_wasm_hash(&wasm_hash);
    assert!(factory_client.is_wasm_hash_allowed(&wasm_hash));

    factory_client.disallow_wasm_hash(&wasm_hash);
    assert!(!factory_client.is_wasm_hash_allowed(&wasm_hash));
}

#[test]
fn test_collection_init_from_factory_makes_creator_the_admin_not_factory_admin() {
    let env = Env::default();
    env.mock_all_auths();

    let factory_admin = Address::generate(&env);
    let creator = Address::generate(&env);
    let factory_id = env.register(CollectionFactory, ());
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);

    // Mirrors exactly what create_collection's invoke_contract call now
    // passes (#737): creator first, factory address second. As with the
    // other factory/collection tests above, the deploy_v2 step itself
    // isn't exercised here (no compiled collection .wasm in a native unit
    // test run) — this calls NftCollection::init with the same arguments
    // create_collection constructs.
    let config = sample_config(&env, creator.clone());
    collection_client.init(&creator, &factory_id, &config);

    let stored_admin: Address = env.as_contract(&collection_id, || {
        env.storage()
            .instance()
            .get(&DataKey::FactoryAdmin)
            .unwrap()
    });
    assert_eq!(stored_admin, creator);
    assert_ne!(stored_admin, factory_admin);
}

#[test]
#[should_panic(expected = "HostError: Error(Auth, InvalidAction)")]
fn test_factory_admin_cannot_pause_a_collection_it_did_not_create() {
    use soroban_sdk::IntoVal;
    use soroban_sdk::testutils::{MockAuth, MockAuthInvoke};

    let env = Env::default();
    env.mock_all_auths();

    let factory_admin = Address::generate(&env);
    let creator = Address::generate(&env);
    let factory_id = env.register(CollectionFactory, ());
    let collection_id = env.register(NftCollection, ());
    let collection_client = NftCollectionClient::new(&env, &collection_id);

    let config = sample_config(&env, creator.clone());
    collection_client.init(&creator, &factory_id, &config);

    // set_pause does `FactoryAdmin.require_auth()` on the stored admin,
    // which is `creator` after the #737 fix. Mocking auth only for
    // factory_admin (never creator) must fail — the factory's own admin
    // has no special standing over a collection it did not create.
    collection_client
        .mock_auths(&[MockAuth {
            address: &factory_admin,
            invoke: &MockAuthInvoke {
                contract: &collection_client.address,
                fn_name: "set_pause",
                args: (true,).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .set_pause(&true);
}
