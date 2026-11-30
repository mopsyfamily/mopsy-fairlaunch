// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title VestingVault (SOREYA, soreya.family)
/// @notice Holds creator/treasury allocations. Schedules are written once by the factory at launch and can never
/// be changed, cancelled or transferred. Nothing vests before `cliff`; then linear from `cliff` to `end`.
/// A plain lock is cliff == end. Anyone may trigger release; tokens only ever go to the beneficiary.
contract VestingVault {
    using SafeERC20 for IERC20;

    struct Schedule {
        address token;
        address beneficiary;
        uint128 total;
        uint128 released;
        uint64 start;
        uint64 cliff;
        uint64 end;
    }

    address public immutable factory;
    Schedule[] private _schedules;

    event ScheduleCreated(
        uint256 indexed id, address indexed token, address indexed beneficiary, uint256 total, uint64 cliff, uint64 end
    );
    event Released(uint256 indexed id, address indexed beneficiary, uint256 amount);

    error OnlyFactory();
    error UnknownSchedule();

    constructor() {
        factory = msg.sender;
    }

    /// @dev Factory transfers `total` tokens here before calling.
    function create(address token, address beneficiary, uint128 total, uint64 cliff, uint64 end)
        external
        returns (uint256 id)
    {
        if (msg.sender != factory) revert OnlyFactory();
        id = _schedules.length;
        _schedules.push(Schedule(token, beneficiary, total, 0, uint64(block.timestamp), cliff, end));
        emit ScheduleCreated(id, token, beneficiary, total, cliff, end);
    }

    function vested(uint256 id) public view returns (uint256) {
        Schedule memory s = _get(id);
        if (block.timestamp < s.cliff) return 0;
        if (block.timestamp >= s.end) return s.total;
        // cliff <= now < end here, so end > cliff.
        return uint256(s.total) * (block.timestamp - s.cliff) / (s.end - s.cliff);
    }

    function releasable(uint256 id) public view returns (uint256) {
        return vested(id) - _get(id).released;
    }

    function release(uint256 id) external returns (uint256 amount) {
        amount = releasable(id);
        if (amount == 0) return 0;
        Schedule storage s = _schedules[id];
        s.released += uint128(amount);
        IERC20(s.token).safeTransfer(s.beneficiary, amount);
        emit Released(id, s.beneficiary, amount);
    }

    function getSchedule(uint256 id) external view returns (Schedule memory) {
        return _get(id);
    }

    function scheduleCount() external view returns (uint256) {
        return _schedules.length;
    }

    function _get(uint256 id) private view returns (Schedule storage) {
        if (id >= _schedules.length) revert UnknownSchedule();
        return _schedules[id];
    }
}
