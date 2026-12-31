#pragma once
#include <boost/asio/co_spawn.hpp>
#include <boost/asio/thread_pool.hpp>
#include <boost/asio/use_awaitable.hpp>

namespace ns {
template<class F>
boost::asio::awaitable<std::invoke_result_t<F>> invoke_worker(F fn) {
    co_return fn();
}
// Return to the caller's executor. The caller owns referenced inputs until completion.
template<class F>
auto on_worker(boost::asio::thread_pool& worker, F fn) {
    return boost::asio::co_spawn(worker,invoke_worker(std::move(fn)),boost::asio::use_awaitable);
}
} // namespace ns
