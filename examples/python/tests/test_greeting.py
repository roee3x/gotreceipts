from greeting import greeting


def test_a_name_is_greeted() -> None:
    assert greeting("Ada") == "Hello, Ada."


def test_spaces_around_a_name_are_left_out() -> None:
    assert greeting("  Ada  ") == "Hello, Ada."


def test_no_name_greets_everybody() -> None:
    assert greeting("") == "Hello, everybody."
