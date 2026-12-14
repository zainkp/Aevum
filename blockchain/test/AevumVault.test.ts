import { expect } from 'chai';
import { network } from 'hardhat';

const DAY = 24 * 60 * 60;
const INTERVAL_180_DAYS = 180 * DAY;
const GRACE_30_DAYS = 30 * DAY;

const VaultStatus = {
  Active: 0n,
  GracePeriod: 1n,
  RecoveryEligible: 2n,
  Recovered: 3n,
} as const;

describe('AevumVault', function () {
  async function deployAevumVaultFixture() {
    const connection = await network.connect();
    const { ethers, networkHelpers } = connection;
    const [owner, beneficiary, stranger, newBeneficiary] = await ethers.getSigners();
    const contract = await ethers.deployContract('AevumVault');
    await contract.waitForDeployment();

    const vaultId = ethers.keccak256(ethers.toUtf8Bytes('vault-uuid-001'));
    const emptyVaultId = ethers.keccak256(ethers.toUtf8Bytes('vault-uuid-002'));

    return {
      ethers,
      networkHelpers,
      contract,
      owner,
      beneficiary,
      stranger,
      newBeneficiary,
      vaultId,
      emptyVaultId,
    };
  }

  it('registers a vault with 180-day interval & 30-day grace period (with and without beneficiary)', async function () {
    const { ethers, contract, owner, beneficiary, vaultId, emptyVaultId } =
      await deployAevumVaultFixture();

    await expect(
      contract
        .connect(owner)
        .registerVault(vaultId, beneficiary.address, INTERVAL_180_DAYS, GRACE_30_DAYS)
    )
      .to.emit(contract, 'VaultRegistered')
      .withArgs(
        vaultId,
        owner.address,
        beneficiary.address,
        INTERVAL_180_DAYS,
        GRACE_30_DAYS,
        (ts: bigint) => ts > 0n
      );

    const vault = await contract.getVault(vaultId);
    expect(vault.owner).to.equal(owner.address);
    expect(vault.beneficiary).to.equal(beneficiary.address);
    expect(vault.checkInInterval).to.equal(INTERVAL_180_DAYS);
    expect(vault.gracePeriod).to.equal(GRACE_30_DAYS);
    expect(vault.recovered).to.equal(false);
    expect(vault.recoveredAt).to.equal(0n);
    expect(vault.lastCheckIn).to.equal(vault.createdAt);

    expect(await contract.getVaultStatus(vaultId)).to.equal(VaultStatus.Active);
    expect(await contract.isRecoveryEligible(vaultId)).to.equal(false);

    const [checkInDeadline, recoveryEligibleAt] = await contract.getDeadlines(vaultId);
    expect(checkInDeadline).to.equal(vault.lastCheckIn + BigInt(INTERVAL_180_DAYS));
    expect(recoveryEligibleAt).to.equal(checkInDeadline + BigInt(GRACE_30_DAYS));

    // Also allow registering without an initial beneficiary (address(0))
    await expect(
      contract
        .connect(owner)
        .registerVault(emptyVaultId, ethers.ZeroAddress, INTERVAL_180_DAYS, GRACE_30_DAYS)
    ).to.emit(contract, 'VaultRegistered');

    const emptyVault = await contract.getVault(emptyVaultId);
    expect(emptyVault.beneficiary).to.equal(ethers.ZeroAddress);
  });

  it('reverts on duplicate vaultId, self-beneficiary, and out-of-bounds schedule', async function () {
    const { ethers, contract, owner, beneficiary, vaultId } =
      await deployAevumVaultFixture();

    await contract
      .connect(owner)
      .registerVault(vaultId, beneficiary.address, INTERVAL_180_DAYS, GRACE_30_DAYS);

    // Duplicate vaultId
    await expect(
      contract
        .connect(owner)
        .registerVault(vaultId, beneficiary.address, INTERVAL_180_DAYS, GRACE_30_DAYS)
    ).to.be.revertedWithCustomError(contract, 'VaultAlreadyExists');

    const id2 = ethers.keccak256(ethers.toUtf8Bytes('vault-self-ben'));
    await expect(
      contract
        .connect(owner)
        .registerVault(id2, owner.address, INTERVAL_180_DAYS, GRACE_30_DAYS)
    ).to.be.revertedWithCustomError(contract, 'InvalidBeneficiary');

    const id3 = ethers.keccak256(ethers.toUtf8Bytes('vault-bad-interval-low'));
    await expect(
      contract
        .connect(owner)
        .registerVault(id3, beneficiary.address, DAY - 1, GRACE_30_DAYS)
    ).to.be.revertedWithCustomError(contract, 'InvalidSchedule');

    const id4 = ethers.keccak256(ethers.toUtf8Bytes('vault-bad-interval-high'));
    await expect(
      contract
        .connect(owner)
        .registerVault(id4, beneficiary.address, 3651 * DAY, GRACE_30_DAYS)
    ).to.be.revertedWithCustomError(contract, 'InvalidSchedule');

    const id5 = ethers.keccak256(ethers.toUtf8Bytes('vault-bad-grace-low'));
    await expect(
      contract
        .connect(owner)
        .registerVault(id5, beneficiary.address, INTERVAL_180_DAYS, DAY - 1)
    ).to.be.revertedWithCustomError(contract, 'InvalidSchedule');

    const id6 = ethers.keccak256(ethers.toUtf8Bytes('vault-bad-grace-high'));
    await expect(
      contract
        .connect(owner)
        .registerVault(id6, beneficiary.address, INTERVAL_180_DAYS, 366 * DAY)
    ).to.be.revertedWithCustomError(contract, 'InvalidSchedule');
  });

  it('allows owner checkIn, updateBeneficiary, and updateSchedule; rejects non-owners', async function () {
    const { ethers, networkHelpers, contract, owner, beneficiary, stranger, newBeneficiary, vaultId } =
      await deployAevumVaultFixture();

    await contract
      .connect(owner)
      .registerVault(vaultId, beneficiary.address, INTERVAL_180_DAYS, GRACE_30_DAYS);

    await networkHelpers.time.increase(10 * DAY);

    await expect(contract.connect(owner).checkIn(vaultId))
      .to.emit(contract, 'CheckedIn')
      .withArgs(vaultId, owner.address, (ts: bigint) => ts > 0n);

    await expect(contract.connect(owner).updateBeneficiary(vaultId, newBeneficiary.address))
      .to.emit(contract, 'BeneficiaryUpdated')
      .withArgs(vaultId, beneficiary.address, newBeneficiary.address);

    // Owner can also clear beneficiary to ZeroAddress
    await expect(contract.connect(owner).updateBeneficiary(vaultId, ethers.ZeroAddress))
      .to.emit(contract, 'BeneficiaryUpdated')
      .withArgs(vaultId, newBeneficiary.address, ethers.ZeroAddress);

    // Owner cannot set self as beneficiary
    await expect(
      contract.connect(owner).updateBeneficiary(vaultId, owner.address)
    ).to.be.revertedWithCustomError(contract, 'InvalidBeneficiary');

    const newInterval = 365 * DAY;
    const newGrace = 45 * DAY;
    await expect(contract.connect(owner).updateSchedule(vaultId, newInterval, newGrace))
      .to.emit(contract, 'ScheduleUpdated')
      .withArgs(vaultId, newInterval, newGrace);

    // Non-owner calls revert with NotVaultOwner
    await expect(contract.connect(stranger).checkIn(vaultId)).to.be.revertedWithCustomError(
      contract,
      'NotVaultOwner'
    );
    await expect(
      contract.connect(stranger).updateBeneficiary(vaultId, stranger.address)
    ).to.be.revertedWithCustomError(contract, 'NotVaultOwner');
    await expect(
      contract.connect(stranger).updateSchedule(vaultId, INTERVAL_180_DAYS, GRACE_30_DAYS)
    ).to.be.revertedWithCustomError(contract, 'NotVaultOwner');
  });

  it('transitions to GracePeriod after 180 days + 1s and blocks recovery until grace period ends', async function () {
    const { networkHelpers, contract, owner, beneficiary, vaultId } =
      await deployAevumVaultFixture();

    await contract
      .connect(owner)
      .registerVault(vaultId, beneficiary.address, INTERVAL_180_DAYS, GRACE_30_DAYS);

    await networkHelpers.time.increase(INTERVAL_180_DAYS + 1);

    expect(await contract.getVaultStatus(vaultId)).to.equal(VaultStatus.GracePeriod);
    expect(await contract.isRecoveryEligible(vaultId)).to.equal(false);

    await expect(contract.connect(beneficiary).initiateRecovery(vaultId)).to.be.revertedWithCustomError(
      contract,
      'RecoveryNotEligible'
    );
  });

  it('allows owner to cancel GracePeriod via checkIn and return status to Active', async function () {
    const { networkHelpers, contract, owner, beneficiary, vaultId } =
      await deployAevumVaultFixture();

    await contract
      .connect(owner)
      .registerVault(vaultId, beneficiary.address, INTERVAL_180_DAYS, GRACE_30_DAYS);

    await networkHelpers.time.increase(INTERVAL_180_DAYS + 5 * DAY);
    expect(await contract.getVaultStatus(vaultId)).to.equal(VaultStatus.GracePeriod);

    await expect(contract.connect(owner).checkIn(vaultId)).to.emit(contract, 'CheckedIn');
    expect(await contract.getVaultStatus(vaultId)).to.equal(VaultStatus.Active);
    expect(await contract.isRecoveryEligible(vaultId)).to.equal(false);
  });

  it('transitions to RecoveryEligible after 180d + 30d + 1s and rejects non-beneficiaries', async function () {
    const { networkHelpers, contract, owner, beneficiary, stranger, vaultId } =
      await deployAevumVaultFixture();

    await contract
      .connect(owner)
      .registerVault(vaultId, beneficiary.address, INTERVAL_180_DAYS, GRACE_30_DAYS);

    await networkHelpers.time.increase(INTERVAL_180_DAYS + GRACE_30_DAYS + 1);

    expect(await contract.getVaultStatus(vaultId)).to.equal(VaultStatus.RecoveryEligible);
    expect(await contract.isRecoveryEligible(vaultId)).to.equal(true);

    await expect(contract.connect(stranger).initiateRecovery(vaultId)).to.be.revertedWithCustomError(
      contract,
      'NotBeneficiary'
    );
    await expect(contract.connect(owner).initiateRecovery(vaultId)).to.be.revertedWithCustomError(
      contract,
      'NotBeneficiary'
    );
  });

  it('allows owner to cancel recovery via checkIn even while RecoveryEligible before claim', async function () {
    const { networkHelpers, contract, owner, beneficiary, vaultId } =
      await deployAevumVaultFixture();

    await contract
      .connect(owner)
      .registerVault(vaultId, beneficiary.address, INTERVAL_180_DAYS, GRACE_30_DAYS);

    await networkHelpers.time.increase(INTERVAL_180_DAYS + GRACE_30_DAYS + 10);
    expect(await contract.getVaultStatus(vaultId)).to.equal(VaultStatus.RecoveryEligible);

    await contract.connect(owner).checkIn(vaultId);
    expect(await contract.getVaultStatus(vaultId)).to.equal(VaultStatus.Active);
    expect(await contract.isRecoveryEligible(vaultId)).to.equal(false);

    await expect(contract.connect(beneficiary).initiateRecovery(vaultId)).to.be.revertedWithCustomError(
      contract,
      'RecoveryNotEligible'
    );
  });

  it('allows designated beneficiary to initiateRecovery once eligible and locks vault as Recovered', async function () {
    const { networkHelpers, contract, owner, beneficiary, newBeneficiary, vaultId } =
      await deployAevumVaultFixture();

    await contract
      .connect(owner)
      .registerVault(vaultId, beneficiary.address, INTERVAL_180_DAYS, GRACE_30_DAYS);

    await networkHelpers.time.increase(INTERVAL_180_DAYS + GRACE_30_DAYS + 1);

    await expect(contract.connect(beneficiary).initiateRecovery(vaultId))
      .to.emit(contract, 'RecoveryInitiated')
      .withArgs(vaultId, beneficiary.address, (ts: bigint) => ts > 0n);

    const vault = await contract.getVault(vaultId);
    expect(vault.recovered).to.equal(true);
    expect(vault.recoveredAt).to.be.gt(0n);
    expect(await contract.getVaultStatus(vaultId)).to.equal(VaultStatus.Recovered);
    expect(await contract.isRecoveryEligible(vaultId)).to.equal(false);

    // Double recovery reverts
    await expect(contract.connect(beneficiary).initiateRecovery(vaultId)).to.be.revertedWithCustomError(
      contract,
      'VaultAlreadyRecovered'
    );

    // Owner cannot mutate after recovery
    await expect(contract.connect(owner).checkIn(vaultId)).to.be.revertedWithCustomError(
      contract,
      'VaultAlreadyRecovered'
    );
    await expect(
      contract.connect(owner).updateBeneficiary(vaultId, newBeneficiary.address)
    ).to.be.revertedWithCustomError(contract, 'VaultAlreadyRecovered');
    await expect(
      contract.connect(owner).updateSchedule(vaultId, 90 * DAY, 30 * DAY)
    ).to.be.revertedWithCustomError(contract, 'VaultAlreadyRecovered');
  });
});
