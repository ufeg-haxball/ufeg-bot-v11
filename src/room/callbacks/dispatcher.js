function createDispatcher(handlers = {}, context = null) {
  if (handlers === null || typeof handlers !== "object") {
    throw new TypeError("Callback handlers bir nesne olmalıdır.");
  }

  return function dispatch(eventName, ...args) {
    const handler = handlers[eventName];

    if (handler === undefined) {
      return undefined;
    }

    if (typeof handler !== "function") {
      throw new TypeError(`${eventName} handler bir fonksiyon olmalıdır.`);
    }

    return handler.apply(context, args);
  };
}

module.exports = {
  createDispatcher,
};
