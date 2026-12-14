// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/**
 * @title AevumVault
 * @notice Minimalist on-chain continuity registry for Aevum vaults.
 * @dev Stores zero personal information, emails, asset metadata, or encryption keys.
 */
contract AevumVault {
    enum VaultStatus {
        Active,
        GracePeriod,
        RecoveryEligible,
        Recovered
    }

    // Gas-packed into 3 storage slots:
    // Slot 1: owner (20B) + createdAt (8B) + recovered (1B) = 29B
    // Slot 2: beneficiary (20B) + lastCheckIn (8B) = 28B
    // Slot 3: checkInInterval (4B) + gracePeriod (4B) + recoveredAt (8B) = 16B
    struct Vault {
        address owner;
        uint64 createdAt;
        bool recovered;
        address beneficiary;
        uint64 lastCheckIn;
        uint32 checkInInterval;
        uint32 gracePeriod;
        uint64 recoveredAt;
    }

    uint32 public constant MIN_CHECK_IN_INTERVAL = 1 days;
    uint32 public constant MAX_CHECK_IN_INTERVAL = 3650 days;
    uint32 public constant MIN_GRACE_PERIOD = 1 days;
    uint32 public constant MAX_GRACE_PERIOD = 365 days;

    mapping(bytes32 => Vault) private _vaults;

    error VaultAlreadyExists();
    error VaultNotFound();
    error NotVaultOwner();
    error NotBeneficiary();
    error InvalidBeneficiary();
    error InvalidSchedule();
    error VaultAlreadyRecovered();
    error RecoveryNotEligible();

    event VaultRegistered(
        bytes32 indexed vaultId,
        address indexed owner,
        address indexed beneficiary,
        uint32 checkInInterval,
        uint32 gracePeriod,
        uint64 timestamp
    );
    event CheckedIn(bytes32 indexed vaultId, address indexed owner, uint64 timestamp);
    event BeneficiaryUpdated(
        bytes32 indexed vaultId,
        address indexed previousBeneficiary,
        address indexed newBeneficiary
    );
    event ScheduleUpdated(
        bytes32 indexed vaultId,
        uint32 checkInInterval,
        uint32 gracePeriod
    );
    event RecoveryInitiated(
        bytes32 indexed vaultId,
        address indexed beneficiary,
        uint64 timestamp
    );

    function registerVault(
        bytes32 vaultId,
        address beneficiary,
        uint32 checkInInterval,
        uint32 gracePeriod
    ) external {
        if (_vaults[vaultId].owner != address(0)) {
            revert VaultAlreadyExists();
        }
        if (beneficiary == msg.sender) {
            revert InvalidBeneficiary();
        }
        _validateSchedule(checkInInterval, gracePeriod);

        uint64 nowTs = uint64(block.timestamp);
        _vaults[vaultId] = Vault({
            owner: msg.sender,
            createdAt: nowTs,
            recovered: false,
            beneficiary: beneficiary,
            lastCheckIn: nowTs,
            checkInInterval: checkInInterval,
            gracePeriod: gracePeriod,
            recoveredAt: 0
        });

        emit VaultRegistered(
            vaultId,
            msg.sender,
            beneficiary,
            checkInInterval,
            gracePeriod,
            nowTs
        );
    }

    function checkIn(bytes32 vaultId) external {
        Vault storage vault = _requireActiveOwnerVault(vaultId);

        uint64 nowTs = uint64(block.timestamp);
        vault.lastCheckIn = nowTs;

        emit CheckedIn(vaultId, msg.sender, nowTs);
    }

    function updateBeneficiary(bytes32 vaultId, address newBeneficiary) external {
        Vault storage vault = _requireActiveOwnerVault(vaultId);

        if (newBeneficiary == msg.sender) {
            revert InvalidBeneficiary();
        }

        address previousBeneficiary = vault.beneficiary;
        vault.beneficiary = newBeneficiary;

        emit BeneficiaryUpdated(vaultId, previousBeneficiary, newBeneficiary);
    }

    function updateSchedule(
        bytes32 vaultId,
        uint32 newCheckInInterval,
        uint32 newGracePeriod
    ) external {
        Vault storage vault = _requireActiveOwnerVault(vaultId);
        _validateSchedule(newCheckInInterval, newGracePeriod);

        vault.checkInInterval = newCheckInInterval;
        vault.gracePeriod = newGracePeriod;

        emit ScheduleUpdated(vaultId, newCheckInInterval, newGracePeriod);
    }

    function initiateRecovery(bytes32 vaultId) external {
        Vault storage vault = _vaults[vaultId];
        if (vault.owner == address(0)) {
            revert VaultNotFound();
        }
        if (vault.recovered) {
            revert VaultAlreadyRecovered();
        }
        if (vault.beneficiary == address(0) || msg.sender != vault.beneficiary) {
            revert NotBeneficiary();
        }

        uint256 recoveryEligibleAt = uint256(vault.lastCheckIn) +
            uint256(vault.checkInInterval) +
            uint256(vault.gracePeriod);

        if (block.timestamp <= recoveryEligibleAt) {
            revert RecoveryNotEligible();
        }

        uint64 nowTs = uint64(block.timestamp);
        vault.recovered = true;
        vault.recoveredAt = nowTs;

        emit RecoveryInitiated(vaultId, msg.sender, nowTs);
    }

    function getVault(bytes32 vaultId) external view returns (Vault memory) {
        Vault memory vault = _vaults[vaultId];
        if (vault.owner == address(0)) {
            revert VaultNotFound();
        }
        return vault;
    }

    function getVaultStatus(bytes32 vaultId) external view returns (VaultStatus) {
        Vault memory vault = _vaults[vaultId];
        if (vault.owner == address(0)) {
            revert VaultNotFound();
        }
        if (vault.recovered) {
            return VaultStatus.Recovered;
        }

        uint256 checkInDeadline = uint256(vault.lastCheckIn) + uint256(vault.checkInInterval);
        if (block.timestamp <= checkInDeadline) {
            return VaultStatus.Active;
        }

        uint256 recoveryEligibleAt = checkInDeadline + uint256(vault.gracePeriod);
        if (block.timestamp <= recoveryEligibleAt) {
            return VaultStatus.GracePeriod;
        }

        return VaultStatus.RecoveryEligible;
    }

    function getDeadlines(
        bytes32 vaultId
    ) external view returns (uint256 checkInDeadline, uint256 recoveryEligibleAt) {
        Vault memory vault = _vaults[vaultId];
        if (vault.owner == address(0)) {
            revert VaultNotFound();
        }

        checkInDeadline = uint256(vault.lastCheckIn) + uint256(vault.checkInInterval);
        recoveryEligibleAt = checkInDeadline + uint256(vault.gracePeriod);
    }

    function isRecoveryEligible(bytes32 vaultId) external view returns (bool) {
        Vault memory vault = _vaults[vaultId];
        if (vault.owner == address(0)) {
            revert VaultNotFound();
        }
        if (vault.recovered || vault.beneficiary == address(0)) {
            return false;
        }

        uint256 recoveryEligibleAt = uint256(vault.lastCheckIn) +
            uint256(vault.checkInInterval) +
            uint256(vault.gracePeriod);

        return block.timestamp > recoveryEligibleAt;
    }

    function _requireActiveOwnerVault(bytes32 vaultId) private view returns (Vault storage) {
        Vault storage vault = _vaults[vaultId];
        if (vault.owner == address(0)) {
            revert VaultNotFound();
        }
        if (msg.sender != vault.owner) {
            revert NotVaultOwner();
        }
        if (vault.recovered) {
            revert VaultAlreadyRecovered();
        }
        return vault;
    }

    function _validateSchedule(uint32 checkInInterval, uint32 gracePeriod) private pure {
        if (
            checkInInterval < MIN_CHECK_IN_INTERVAL ||
            checkInInterval > MAX_CHECK_IN_INTERVAL ||
            gracePeriod < MIN_GRACE_PERIOD ||
            gracePeriod > MAX_GRACE_PERIOD
        ) {
            revert InvalidSchedule();
        }
    }
}
