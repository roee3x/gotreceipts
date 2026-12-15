def greeting(name: str) -> str:
    """The greeting for one person. A name with nothing in it gets the greeting for everybody."""
    trimmed = name.strip()
    return "Hello, everybody." if trimmed == "" else f"Hello, {trimmed}."
